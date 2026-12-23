import type { NextApiRequest, NextApiResponse } from "next";
import type { ConversationStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import { visibleChannelIds, composeChannelIds } from "@attcos/core/lib/channel-access";
import prisma from "@attcos/core/lib/db";
import { paginate, requireTenant, respondError, strQuery, HttpError } from "@attcos/core/lib/queries";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { getPnForLid } from "@attcos/core/lib/baileys-auth-db";
import { findOrCreateConversation } from "@attcos/core/lib/inbox";
import { listTemplates } from "@attcos/core/lib/message-templates";
import type { Stage } from "@attcos/core/types/inbox";

type Item = Prisma.ConversationGetPayload<{
  include: {
    channel: { select: { provider: true; label: true; phoneNumber: true } };
    contact: true;
    // Audit run-3: masked selects - full rows leaked passwordHash and agent
    // instructions.
    assignedAgent: { select: { id: true, name: true, status: true } };
    assignee: { select: { id: true; name: true; email: true; isOwner: true } };
    tags: { include: { tag: true } };
    deal: { include: { stage: true } };
  };
}>;
// Item + a display phone number + the current pipeline stage. For LID-based
// chats (newer WhatsApp), customerPhone is the raw LID JID used for sending;
// customerPhoneDisplay is the real phone number resolved from Baileys'
// LID→PN mapping (or the bare LID if unresolved). For classic
// @s.whatsapp.net chats it's the bare phone number.
type DisplayItem = Item & {
  customerPhoneDisplay: string;
  lastMessage: { body: string; senderType: string; kind: "TEXT" | "MEDIA" | "OTHER" } | null;
  stage: Stage | null;
  // Count of INBOUND messages newer than this user's last-read watermark
  // (WhatsApp-style unread badge). 0 when the user is caught up. Never counts
  // the user's own or the AI's outbound replies.
  unreadCount: number;
  // PRD 27: contact profile photo URL (media service), null when absent.
  avatarUrl: string | null;
  // PRD 28 Part A: the remembered reply-from override (null = follow the
  // conversation's current channel).
  replyChannelId: string | null;
};
type ListResult = {
  items: DisplayItem[];
  total: number;
  page: number;
  pageSize: number;
};

// String → enum lookup (avoids `as`-narrowing from a Set.has guard).
const STATUS_BY_KEY: Record<string, ConversationStatus> = {
  OPEN: "OPEN",
  PENDING: "PENDING",
  RESOLVED: "RESOLVED",
};

// Chat Baru (owner request 2026-11-18).
const newChatSchema = z.object({
  phone: z
    .string()
    .min(8)
    .max(25)
    .regex(/^[+0-9]+$/, "Nomor hanya boleh angka (dan + di depan)."),
  name: z.string().max(120).optional(),
});

type CreateResult = { conversationId: string; created: boolean };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<ListResult | CreateResult>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);
  const userId = session.user.id;

  return withTenantContext(tenantId, async () => {
    // PRD 29 section 6: the inbox list is channel-scoped - a user sees only
    // conversations on channels their grants let them see.
    const visible = await visibleChannelIds(session);
    const channelScope = visible ? { channelId: { in: visible } } : {};

    if (req.method === "GET") {
      if (!requirePermission(session, "inbox.lihat")) {
        return respondError(res, "PERMISSION_DENIED", "Tidak punya akses percakapan.");
      }
      const { skip, take, page, pageSize } = paginate(req.query);
      const canSeeInternal = requirePermission(session, "inbox.catatan");
      const statusKey = strQuery(req.query, "status");
      const status = statusKey ? STATUS_BY_KEY[statusKey] : undefined;
      const assignedAgentId = strQuery(req.query, "assignedAgentId");
      const assigneeUserId = strQuery(req.query, "assigneeUserId");
      const search = strQuery(req.query, "search");
      const tagId = strQuery(req.query, "tagId");
      const channelId = strQuery(req.query, "channelId");
      const roleId = strQuery(req.query, "roleId");
      const stageId = strQuery(req.query, "stageId");
      const dateFrom = strQuery(req.query, "dateFrom");
      const dateTo = strQuery(req.query, "dateTo");
      const parsedFrom = dateFrom ? new Date(dateFrom) : null;
      const parsedTo = dateTo ? new Date(dateTo) : null;
      const fromDate =
        parsedFrom && !Number.isNaN(parsedFrom.getTime()) ? parsedFrom : undefined;
      let toDate =
        parsedTo && !Number.isNaN(parsedTo.getTime()) ? parsedTo : undefined;
      if (toDate && dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        toDate.setUTCHours(23, 59, 59, 999);
      }

      const channelIdFilter = channelId
        ? visible
          ? { in: visible.filter((id) => id === channelId) }
          : channelId
        : undefined;
      const where: Prisma.ConversationWhereInput = {
        tenantId,
        ...channelScope,
        ...(status ? { status } : {}),
        ...(assignedAgentId ? { assignedAgentId } : {}),
        ...(assigneeUserId ? { assigneeUserId } : {}),
        ...(search
          ? {
              OR: [
                { customerPhone: { contains: search } },
                { contact: { is: { name: { contains: search, mode: "insensitive" } } } },
              ],
            }
          : {}),
        ...(tagId ? { tags: { some: { tagId } } } : {}),
        ...(channelIdFilter !== undefined ? { channelId: channelIdFilter } : {}),
        ...(roleId ? { assignee: { is: { roleId } } } : {}),
        ...(stageId ? { deal: { is: { stageId } } } : {}),
        ...(fromDate || toDate
          ? {
              lastMessageAt: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lte: toDate } : {}),
              },
            }
          : {}),
      };

      const [items, total] = await Promise.all([
        prisma.conversation.findMany({
          where,
          skip,
          take,
          include: {
            channel: { select: { provider: true, label: true, phoneNumber: true } },
            contact: {
              include: {
                categories: { include: { category: true } },
                tags: { include: { tag: true } },
              },
            },
            // Audit run-3 (inbox-assignee-passwordhash-disclosure): never
            // include the full User/Agent rows - passwordHash and agent
            // instructions leaked through `true`. Select exactly what the
            // client types declare (types/inbox.ts User / Agent).
            assignedAgent: { select: { id: true, name: true, status: true } },
            assignee: { select: { id: true, name: true, email: true, isOwner: true } },
            tags: { include: { tag: true } },
            deal: { include: { stage: true } },
            messages: {
              take: 1,
              orderBy: { createdAt: "desc" },
              where: canSeeInternal ? undefined : { isInternal: false },
              select: { body: true, senderType: true, kind: true },
            },
          },
          orderBy: { lastMessageAt: "desc" },
        }),
        prisma.conversation.count({ where }),
      ]);

      // Unread badges: this user's last-read watermark per conversation, then
      // count INBOUND messages newer than the watermark. Conversations without
      // a watermark row count from 0 (never opened → every inbound is unread).
      const reads = await prisma.conversationRead.findMany({
        where: { tenantId, userId, conversationId: { in: items.map((i) => i.id) } },
        select: { conversationId: true, lastReadAt: true },
      });
      const readByConv = new Map(reads.map((r) => [r.conversationId, r.lastReadAt]));
      // Unread badges: ONE grouped count over the page's conversations
      // (audit 2026-11-29 M20 - the old per-conversation message.count was
      // an N+1 on the hot poll path), each branch scoped by this user's
      // last-read watermark - same shape the pipeline list uses.
      const unreadConditions = items.map((item) => {
        const watermark = readByConv.get(item.id);
        return watermark
          ? { conversationId: item.id, createdAt: { gt: watermark } }
          : { conversationId: item.id };
      });
      const unreadRows =
        unreadConditions.length > 0
          ? await prisma.message.groupBy({
              by: ["conversationId"],
              where: { tenantId, direction: "INBOUND", OR: unreadConditions },
              _count: { id: true },
            })
          : [];
      const unreadCounts = new Map(
        unreadRows.map((g) => [g.conversationId, g._count.id])
      );

      // Legacy template rows stored "[Template: name]" as the message body.
      // Resolve them to the synced template text so the left-pane preview
      // matches what the customer sees, same as new sends.
      const templateMarkerRe = /^\[Template:\s*(.+?)\]$/i;
      const hasTemplateMarker = items.some((item) =>
        templateMarkerRe.test((item.messages[0]?.body ?? "").trim())
      );
      const templateBodies = new Map<string, string>();
      if (hasTemplateMarker) {
        const templates = await listTemplates(tenantId);
        for (const t of templates) {
          if (t.kind === "META" && t.metaName && t.body.trim()) {
            templateBodies.set(t.metaName, t.body.trim());
          }
        }
      }

      // Resolve LID → real phone number for display + attach the last message + stage.
      // PRD 27 + audit run-2 (avatar PII): avatarUrl points at the SESSION-
      // AUTHENTICATED BFF route (same origin, tenantId enforced) - never the
      // public UUID-only media route, which stays reserved for Meta-fetchable
      // promo assets.
      const itemsWithDisplay: DisplayItem[] = await Promise.all(
        items.map(async (item) => {
          let customerPhoneDisplay = item.customerPhone;
          if (item.customerPhone.includes("@lid")) {
            const pn = await getPnForLid(item.channelId, item.customerPhone);
            customerPhoneDisplay = pn ?? item.customerPhone.split("@")[0];
          } else if (item.customerPhone.includes("@s.whatsapp.net")) {
            customerPhoneDisplay = item.customerPhone.split("@")[0];
          }
          const { messages: lastMsgs, ...rest } = item;
          const rawLastBody = lastMsgs[0]?.body ?? "";
          const marker = rawLastBody.trim().match(templateMarkerRe);
          const lastBody = marker
            ? templateBodies.get(marker[1].trim()) ?? rawLastBody
            : rawLastBody;
          const lastMessage = lastMsgs[0]
            ? {
                body: lastBody,
                senderType: lastMsgs[0].senderType,
                kind: lastMsgs[0].kind,
              }
            : null;
          const stage = item.deal?.stage ?? null;
          const avatarUrl =
            item.contact?.avatarMediaId
              ? `/api/dashboard/media/${item.contact.avatarMediaId}`
              : null;
          // PRD 28 Part A: the remembered composer override, read straight
          // off the settings Json (null when never set).
          const convSettings = (item.settings as Record<string, unknown> | null) ?? {};
          const replyChannelId =
            typeof convSettings.replyChannelId === "string" ? convSettings.replyChannelId : null;
          return {
            ...rest,
            stage,
            customerPhoneDisplay,
            lastMessage,
            unreadCount: unreadCounts.get(item.id) ?? 0,
            avatarUrl,
            replyChannelId,
          };
        })
      );

      return res.status(200).json(apiOk({ items: itemsWithDisplay, total, page, pageSize }));
    }

    if (req.method === "POST") {
      // Chat Baru (owner request 2026-11-18): start a chat with a number
      // before the customer writes in. Same find-or-create as inbound, so a
      // known number reopens its existing thread instead of duplicating.
      if (!requirePermission(session, "inbox.balas")) {
        return respondError(
          res,
          "PERMISSION_DENIED",
          "Hanya owner/staff yang dapat memulai percakapan."
        );
      }
      const parsed = newChatSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondError(res, "VALIDATION_ERROR", parsed.error.message);
      }
      // Same channel choice as Tambah Lead: the connected channel, else the
      // first channel (the chat must have a channel to be sendable at all) -
      // restricted to the channels the user may compose on (PRD 29).
      const compose = await composeChannelIds(session);
      const channelScope2 = compose ? { id: { in: compose } } : {};
      const channel =
        (await prisma.channel.findFirst({
          where: { tenantId, status: "CONNECTED", ...channelScope2 },
          orderBy: { createdAt: "asc" },
        })) ??
        (await prisma.channel.findFirst({
          where: { tenantId, ...channelScope2 },
          orderBy: { createdAt: "asc" },
        }));
      if (!channel) {
        return respondError(
          res,
          "VALIDATION_ERROR",
          "Hubungkan saluran WhatsApp terlebih dahulu."
        );
      }
      try {
        const digits = parsed.data.phone.replace(/[^0-9]/g, "");
        const phone = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
        const { conversation, created } = await findOrCreateConversation(
          tenantId,
          channel.id,
          phone
        );
        if (parsed.data.name?.trim()) {
          await prisma.contact.update({
            where: { tenantId_phone: { tenantId, phone } },
            data: { name: parsed.data.name.trim() },
          });
        }
        return res.status(200).json(
          apiOk({ conversationId: conversation.id, created })
        );
      } catch (err) {
        if (err instanceof HttpError) {
          return respondError(res, err.code, err.message);
        }
        return respondError(
          res,
          "INTERNAL_ERROR",
          "Gagal memulai percakapan."
        );
      }
    }

    return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
  });
}
