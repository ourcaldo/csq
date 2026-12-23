import type { NextApiRequest, NextApiResponse } from "next";
import type { Message } from "@prisma/client";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { visibleChannelIds, composeChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import {
  HttpError,
  requireTenant,
  respondError,
} from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { recordOutboundMessage } from "@attcos/core/lib/inbox";
import { enqueueOutbound, awaitOutbound } from "@attcos/core/lib/outbox";
import { logAction } from "@attcos/core/lib/audit";
import { listTemplates } from "@attcos/core/lib/message-templates";
import {
  channelWabaId,
  findMetaTemplateForWaba,
} from "@attcos/core/lib/template-scope";

// Human-initiated template send. Templates are pre-approved in Meta Business
// Manager and are the only way to reach a customer outside the 24h Cloud API
// customer-service window - so this path deliberately does NOT apply the 24h
// guard that `sendHumanReply` enforces. Baileys' sendTemplate delegates to
// free-form text (no window restriction either way).
const sendTemplateSchema = z.object({
  templateName: z.string().min(1),
  language: z.string().default("id"),
  // Optional reply-from override, same as the text reply endpoint.
  channelId: z.string().uuid().optional(),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<Message>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    const { id } = req.query;
    if (typeof id !== "string") {
      return respondError(res, "VALIDATION_ERROR", "ID percakapan tidak valid.");
    }

    // Ensure the conversation belongs to this tenant before any work.
    // PRD 29 section 6: only conversations on visible channels.
    const visibleCh = await visibleChannelIds(session);
    const channelScope = visibleCh ? { channelId: { in: visibleCh } } : {};
    const conversation = await prisma.conversation.findFirst({
      where: { id, tenantId, ...channelScope },
      include: { channel: true },
    });
    if (!conversation) {
      return respondError(res, "NOT_FOUND", "Percakapan tidak ditemukan.");
    }

    if (req.method !== "POST") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    // OWNER + STAFF can send templates (same gate as human replies, FR-IC-005).
    if (!requirePermission(session, "inbox.template_kirim")) {
      return respondError(
        res,
        "PERMISSION_DENIED",
        "Hanya owner atau staff yang dapat mengirim template."
      );
    }
    const parsed = sendTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }

    // Audit run-4 (kirim-grant-unenforced): KIRIM gates the actual send.
    const targetChannelId = parsed.data.channelId ?? conversation.channelId;
    const composeSet = await composeChannelIds(session);
    if (composeSet !== null && !composeSet.includes(targetChannelId)) {
      return respondError(res, "PERMISSION_DENIED", "Tidak punya izin mengirim di saluran ini.");
    }
    const targetChannel =
      targetChannelId === conversation.channel.id
        ? conversation.channel
        : await prisma.channel.findFirst({
            where: { id: targetChannelId, tenantId, status: "CONNECTED" },
          });
    if (!targetChannel) {
      return respondError(
        res,
        "VALIDATION_ERROR",
        "Saluran pilihan tidak tersedia - pilih saluran lain atau gunakan saluran percakapan."
      );
    }

    // Meta templates belong to a specific WABA. Reject a cross-WABA send
    // before calling Meta (Meta 132001 template not found in translation).
    let templateBody = "";
    if (targetChannel.provider === "CLOUD_API") {
      const wabaId = channelWabaId(targetChannel);
      if (!wabaId) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Saluran Cloud API ini belum memiliki WABA ID. Sync ulang saluran di halaman Saluran."
        );
      }
      const templates = await listTemplates(tenantId);
      const match = findMetaTemplateForWaba(
        templates,
        parsed.data.templateName,
        parsed.data.language,
        wabaId
      );
      if (!match) {
        const otherWaba = templates.some(
          (t) =>
            t.kind === "META" &&
            t.metaName === parsed.data.templateName &&
            (t.metaLanguage ?? "id") === parsed.data.language
        );
        return respondError(
          res,
          "VALIDATION_ERROR",
          otherWaba
            ? `Template "${parsed.data.templateName}" berasal dari saluran lain. Pilih template yang sesuai dengan saluran ${targetChannel.label || targetChannel.id}, atau ganti saluran kirim.`
            : `Template "${parsed.data.templateName}" (${parsed.data.language}) belum ada di daftar template tersinkron. Klik Sync di halaman Template Pesan.`
        );
      }
      templateBody = match.body.trim();
    } else {
      return respondError(
        res,
        "VALIDATION_ERROR",
        "Template Meta hanya dapat dikirim melalui saluran WhatsApp Cloud API."
      );
    }

    try {
      // Phase 6: the send flows through the worker's outbox; the bounded await
      // keeps the old synchronous contract (Message row only on success).
      const outboxId = await enqueueOutbound({
        tenantId,
        channelId: targetChannel.id,
        to: conversation.customerPhone,
        templateName: parsed.data.templateName,
        language: parsed.data.language,
        source: "TEMPLATE_SEND",
      });
      const result = await awaitOutbound(outboxId);
      if (result.status !== "SENT") {
        throw new HttpError("INTERNAL_ERROR", result.error ?? "Gagal mengirim template.");
      }

      // Store the template text itself so the thread and left-pane preview
      // read like a normal outgoing message; the marker stays only as a
      // fallback when a synced template has no BODY preview.
      const body = templateBody || `[Template: ${parsed.data.templateName}]`;
      const message = await recordOutboundMessage({
        tenantId,
        conversationId: id,
        senderUserId: session.user.id,
        body,
        waMessageId: result.waMessageId ?? undefined,
      });

      await prisma.conversation.update({
        where: { id },
        data: { lastMessageAt: new Date() },
      });

      await logAction({
        tenantId,
        agentId: null,
        action: "conversation.human_template",
        entityType: "Message",
        entityId: message.id,
        approvalStatus: "NONE",
        customerPhone: conversation.customerPhone,
        afterValue: {
          templateName: parsed.data.templateName,
          language: parsed.data.language,
          channelId: targetChannel.id,
          waMessageId: result.waMessageId,
        },
      });

      return res.status(201).json(apiOk(message));
    } catch (err) {
      if (err instanceof HttpError) {
        return respondError(res, err.code, err.message);
      }
      return respondError(res, "INTERNAL_ERROR", "Gagal mengirim template.");
    }
  });
}
