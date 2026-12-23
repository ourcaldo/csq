import type { NextApiRequest, NextApiResponse } from "next";
import type { Message, Prisma } from "@prisma/client";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { visibleChannelIds, composeChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import {
  HttpError,
  paginate,
  requireTenant,
  respondError,
} from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { sendHumanReply } from "@attcos/core/lib/inbox";

// Human reply body only; `to` is the conversation's customerPhone (server-side
// derived, never client-supplied). `channelId` is the OPTIONAL reply-from
// override (PRD 28 Part A) - the remembered composer selection; validated
// tenant-side inside sendHumanReply.
const sendReplySchema = z.object({
  body: z.string().min(1).max(4096),
  channelId: z.string().uuid().optional(),
  replyToId: z.string().uuid().optional(),
});

type ListResult = {
  items: Message[];
  total: number;
  page: number;
  pageSize: number;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<Message | ListResult>>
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
    });
    if (!conversation) {
      return respondError(res, "NOT_FOUND", "Percakapan tidak ditemukan.");
    }

    if (req.method === "GET") {
      if (!requirePermission(session, "inbox.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses percakapan.");
      }
      const { pageSize } = paginate(req.query);
      const canSeeInternal = requirePermission(session, "inbox.catatan");
      const where: Prisma.MessageWhereInput = {
        tenantId,
        conversationId: id,
        ...(canSeeInternal ? {} : { isInternal: false }),
      };
      const [rows, total] = await Promise.all([
        // The chat panel always wants the LATEST slice of the thread. It used
        // to load the OLDEST pageSize messages (asc, page 1) - fine until a
        // merged conversation grew past the 100 cap, at which point the newest
        // messages (and the SSE-triggered refreshes) never reached the panel.
        // Newest-first for the LIMIT, then reversed for the panel's asc render.
        // shortcut: only the newest pageSize is served; add a before-cursor
        // (load older on scroll up) if full history is ever needed.
        prisma.message.findMany({
          where,
          take: pageSize,
          orderBy: { createdAt: "desc" },
          // Join the human author so internal notes can show who wrote them,
          // and the quoted message preview for replies.
          include: {
            senderUser: { select: { name: true, email: true } },
            replyTo: {
              select: {
                id: true,
                body: true,
                direction: true,
                senderType: true,
                kind: true,
                mediaId: true,
                filename: true,
                senderUser: { select: { name: true, email: true } },
              },
            },
          },
        }),
        prisma.message.count({ where }),
      ]);
      const waIds = rows
        .map((m) => m.waMessageId)
        .filter((x): x is string => !!x);
      const outboxRows =
        waIds.length > 0
          ? await prisma.outboundMessage.findMany({
              where: { tenantId, waMessageId: { in: waIds } },
              select: { waMessageId: true, status: true, error: true },
            })
          : [];
      const outboxByWaId = new Map<string, { status: string; error: string | null }>();
      for (const r of outboxRows) {
        if (r.waMessageId) {
          outboxByWaId.set(r.waMessageId, { status: r.status, error: r.error });
        }
      }
      const items = rows
        .reverse()
        .map(({ senderUser, replyTo, ...m }) => {
          const outbox = m.waMessageId ? outboxByWaId.get(m.waMessageId) : undefined;
          const deliveryStatus: "SENT" | "FAILED" | null =
            outbox?.status === "FAILED" ? "FAILED" : outbox ? "SENT" : null;
          const replyPreview = replyTo
            ? {
                id: replyTo.id,
                body: replyTo.body,
                direction: replyTo.direction,
                senderType: replyTo.senderType,
                senderUserName:
                  replyTo.senderUser?.name ?? replyTo.senderUser?.email ?? null,
                kind: replyTo.kind,
                mediaId: replyTo.mediaId,
                filename: replyTo.filename,
              }
            : null;
          return {
            ...m,
            senderUserName: senderUser?.name ?? senderUser?.email ?? null,
            replyTo: replyPreview,
            deliveryStatus,
            deliveryError: outbox?.status === "FAILED" ? outbox.error : null,
          };
        });
      return res.status(200).json(apiOk({ items, total, page: 1, pageSize }));
    }

    if (req.method === "POST") {
      // OWNER + STAFF can send human replies (FR-IC-005).
      if (!requirePermission(session, "inbox.balas")) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Hanya owner atau staff yang dapat membalas."
        );
      }
      const parsed = sendReplySchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      // Audit run-4 (kirim-grant-unenforced): KIRIM (canCompose) gates the
      // actual send, not just the composer UI - and the body's channel
      // override must be a channel the user may compose on (it used to
      // accept ANY connected tenant channel, even unviewable ones).
      const compose = await composeChannelIds(session);
      const targetChannelId = parsed.data.channelId ?? conversation.channelId;
      if (compose !== null && !compose.includes(targetChannelId)) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Tidak punya izin mengirim di saluran ini."
        );
      }

      try {
        const message = await sendHumanReply({
          conversationId: id,
          tenantId,
          userId: session.user.id,
          body: parsed.data.body,
          ...(parsed.data.channelId ? { channelOverrideId: parsed.data.channelId } : {}),
          ...(parsed.data.replyToId ? { replyToId: parsed.data.replyToId } : {}),
        });
        // Enrich with the author's display name (same shape as the GET).
        const enriched = {
          ...message,
          senderUserName: session.user.name ?? session.user.email ?? null,
        };
        return res.status(201).json(apiOk(enriched));
      } catch (err) {
        if (err instanceof HttpError) {
          return respondError(res, err.code, err.message);
        }
        return respondError(res, "INTERNAL_ERROR", "Gagal mengirim balasan.");
      }
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}
