import type { Channel } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@attcos/core/lib/db";
import { getProvider } from "@attcos/core/lib/whatsapp-provider";
import { hasBaileysSocket } from "@attcos/core/services/baileys";
import { enqueueOutbound, awaitOutbound } from "@attcos/core/lib/outbox";
import { logAction } from "@attcos/core/lib/audit";
import { tenantActive } from "@attcos/core/lib/tenant-status";
import { CLOUD_API_WINDOW_MS } from "@attcos/core/lib/inbox";
import {
  withSystemContext,
  withTenantContext,
} from "@attcos/core/lib/tenant-context";
import type { SendTextResult } from "@attcos/core/types/whatsapp";

// Conversation.settings is a Json column; read it as a plain record so
// debounce keys can be merged without a type assertion (same pattern as the
// scheduler's session-close settings read).
const conversationSettingsRecord = z.record(z.unknown());

// Shared outbound path for every agent-originated WhatsApp message: the normal
// auto-reply (G7), the approval-result follow-up (G1), the error fallback
// (G5), and the truncated "still processing" message (G6). It enforces the
// Cloud API 24h customer-service window - within the window free-form text is
// allowed; outside the window an approved template is required, and if none is
// configured the send is skipped + audited (this is the Meta-compliant behavior,
// not a shortcut: free-form outside 24h is simply not allowed). Baileys has no
// 24h restriction, so it always sends free-form text.
//
// Records an OUTBOUND/AGENT Message row + an audit entry on every successful
// (or intentionally-skipped) send. Never throws to the caller on send failure
// - returns a result so the agent loop can decide whether to surface it.

export type SendAgentMessageResult = {
  sent: boolean;
  skippedWindow: boolean;
  waMessageId?: string;
  messageId?: string;
};

export type SendAgentMessageInput = {
  channel: Channel;
  conversationId: string;
  customerPhone: string;
  body: string;
  agentId?: string | null;
  // Audit action label, e.g. "conversation.agent_reply",
  // "conversation.approval_approved", "conversation.agent_error".
  action: string;
  // Optional template name to use when outside the 24h window (Cloud API). When
  // unset and outside the window, the send is skipped + audited.
  templateName?: string;
  // Extra audit afterValue payload (e.g. { truncated: true } for G6).
  auditAfter?: Record<string, unknown>;
};

export async function sendAgentMessage(
  input: SendAgentMessageInput
): Promise<SendAgentMessageResult> {
  // RLS context (PRD 16 SEC-1): every write below is the channel's tenant.
  // Callers that already hold the context simply re-enter it.
  return withTenantContext(input.channel.tenantId, () =>
    sendAgentMessageInner(input)
  );
}

async function sendAgentMessageInner(
  input: SendAgentMessageInput
): Promise<SendAgentMessageResult> {
  const { channel, conversationId, customerPhone, agentId, action } = input;
  const tenantId = channel.tenantId;

  // SEC-4 (PRD 16) amendment 2026-11-28: the shared sink every agent-originated
  // send flows through, so a suspended tenant sends nothing (reply, fallback,
  // courtesy, approval follow-up, session close). Not an error: "not sent".
  if (!(await tenantActive(tenantId))) {
    return { sent: false, skippedWindow: false };
  }

  const provider = getProvider(channel);

  // WhatsApp renders bold as *text* (single asterisks) - the LLM replies in
  // markdown (**text**), which WhatsApp shows as literal asterisks. Convert
  // markdown formatting to WhatsApp's at the WhatsApp boundary only (the
  // dashboard keeps the original markdown, which it renders well). Italic
  // first (single *x* not part of **x**, and not a list bullet), then bold.
  // Markdown links [label](url) don't render in WhatsApp either - flatten to
  // label + url.
  let body = input.body;
  if (channel.provider === "CLOUD_API" || channel.provider === "BAILEYS") {
    body = body
      .replace(
        /(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g,
        (m, c) => (c.startsWith(" ") ? m : `_${c}_`)
      )
      .replace(/\*\*([^*]+)\*\*/g, "*$1*")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)");
  }

  // 24h customer-service window - Cloud API only (FR-MS-003). Baileys bypasses.
  let useTemplate = false;
  let templateToSend: string | undefined;
  if (channel.provider === "CLOUD_API") {
    const lastInbound = await prisma.message.findFirst({
      where: { conversationId, tenantId, direction: "INBOUND" },
      orderBy: { createdAt: "desc" },
    });
    const withinWindow =
      !!lastInbound &&
      Date.now() - lastInbound.createdAt.getTime() <= CLOUD_API_WINDOW_MS;
    if (!withinWindow) {
      if (input.templateName) {
        useTemplate = true;
        templateToSend = input.templateName;
      } else {
        // No approved template configured and the window is closed: free-form
        // text is not permitted by Meta. Skip the send and audit it so the gap
        // is visible rather than silently dropping the message.
        await logAction({
          tenantId,
          agentId: agentId ?? null,
          action: "conversation.agent_send_skipped_window",
          entityType: "Message",
          entityId: conversationId,
          approvalStatus: "NONE",
          customerPhone,
          afterValue: { reason: "24h window closed and no template configured", body },
        });
        return { sent: false, skippedWindow: true };
      }
    }
  }

  // Phase 7: web processes (dashboard/api) hold no Baileys socket - a
  // Baileys send from them flows through the worker's outbox. Inside the
  // worker (the socket owner) the direct path runs as before. Template
  // sends are Cloud API only (Baileys delegates to text), so the outbox
  // path always carries the plain body.
  let sendResult: SendTextResult;
  if (
    channel.provider === "BAILEYS" &&
    !useTemplate &&
    !hasBaileysSocket(channel.id)
  ) {
    const outboxId = await enqueueOutbound({
      tenantId,
      channelId: channel.id,
      to: customerPhone,
      body,
      source: "REPLY",
    });
    const outboxResult = await awaitOutbound(outboxId);
    if (outboxResult.status !== "SENT") {
      throw new Error(outboxResult.error ?? "Gagal mengirim balasan agent.");
    }
    sendResult = { waMessageId: outboxResult.waMessageId ?? undefined };
  } else {
    sendResult = useTemplate && templateToSend
      ? await provider.sendTemplate({
          to: customerPhone,
          templateName: templateToSend,
          languageCode: process.env.WHATSAPP_TEMPLATE_LANG ?? "id",
        })
      : await provider.sendText({ to: customerPhone, body });
  }

  const message = await prisma.message.create({
    data: {
      tenantId,
      conversationId,
      direction: "OUTBOUND",
      senderType: "AGENT",
      senderAgentId: agentId ?? undefined,
      body,
      waMessageId: sendResult.waMessageId,
    },
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: new Date() },
  });

  await logAction({
    tenantId,
    agentId: agentId ?? null,
    action,
    entityType: "Message",
    entityId: message.id,
    approvalStatus: "NONE",
    customerPhone,
    afterValue: {
      body,
      waMessageId: sendResult.waMessageId,
      ...(input.auditAfter ?? {}),
    },
  });

  return {
    sent: true,
    skippedWindow: false,
    waMessageId: sendResult.waMessageId,
    messageId: message.id,
  };
}

// Resolve the channel for a conversation (used by G1's approval follow-up,
// where we have a conversationId but not a channel in hand). Returns the
// channel only if it is CONNECTED - a disconnected channel must not receive an
// auto-follow-up (matches the agent loop's stand-down rule).
export async function resolveConnectedChannel(
  conversationId: string
): Promise<{ channel: Channel; conversationId: string; customerPhone: string } | null> {
  // Cross-tenant conversation lookup: bypass context (PRD 16 SEC-1).
  return withSystemContext(async () => {
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { channel: true },
    });
    if (!conv || conv.channel.status !== "CONNECTED") return null;
    return {
      channel: conv.channel,
      conversationId: conv.id,
      customerPhone: conv.customerPhone,
    };
  });
}

// D6 + vision (PRD 03 amendment 2026-11-12): a NON-IMAGE media inbound
// (video/document/audio) must never reach the LLM - the agent would be
// answering "[image]". Images with stored bytes instead drive a vision turn
// upstream, so this path is the fallback for everything else: the customer
// gets ONE short reply per debounce window, and the message is stored for the
// human inbox. Debounce state lives on Conversation.settings (same pattern as
// the scheduler's session-close tracking); the small check-then-send race
// between two simultaneous videos is accepted - the worst case is one extra
// courtesy message, never an LLM turn.
const NON_TEXT_REPLY_DEBOUNCE_MS = 10 * 60 * 1000;
const NON_TEXT_REPLY_BODY =
  "Maaf, saya belum bisa membuka video, audio, atau file. Tulis dalam teks ya, Kak, supaya saya bisa bantu.";

export async function replyToNonText(args: {
  channel: Channel;
  conversationId: string;
}): Promise<void> {
  // RLS context: the channel's tenant (webhook callers already hold it).
  await withTenantContext(args.channel.tenantId, async () => {
    await replyToNonTextInner(args);
  });
}

async function replyToNonTextInner(args: {
  channel: Channel;
  conversationId: string;
}): Promise<void> {
  const { channel, conversationId } = args;
  // SEC-4 (PRD 16) amendment 2026-11-28: a suspended tenant gets no courtesy
  // reply (and no debounce write) - return before any enqueue/send.
  if (!(await tenantActive(channel.tenantId))) return;
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId: channel.tenantId },
  });
  if (!conversation) return;
  // A human owns the conversation: they see the media in the inbox; no auto reply.
  if (conversation.assigneeUserId) return;
  // Owner direction 2026-11-30: an inactive or unassigned agent means total
  // silence - the non-text courtesy reply only speaks for an ACTIVE agent.
  const agentId = conversation.assignedAgentId ?? channel.agentId;
  if (!agentId) return;
  const agent = await prisma.agent.findFirst({
    where: { id: agentId, tenantId: channel.tenantId },
    select: { status: true },
  });
  if (!agent || agent.status !== "ACTIVE") return;

  const settingsParsed = conversationSettingsRecord.safeParse(
    conversation.settings ?? {}
  );
  const settings = settingsParsed.success ? settingsParsed.data : {};
  const lastRaw =
    typeof settings.lastNonTextReplyAt === "string"
      ? Date.parse(settings.lastNonTextReplyAt)
      : NaN;
  if (!Number.isNaN(lastRaw) && Date.now() - lastRaw < NON_TEXT_REPLY_DEBOUNCE_MS) {
    return;
  }
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { settings: { ...settings, lastNonTextReplyAt: new Date().toISOString() } },
  });

  // sendAgentMessage enforces the 24h window; outside it this is skipped and
  // audited (correct - a proactive media ack is not worth a Meta template).
  await sendAgentMessage({
    channel,
    conversationId,
    customerPhone: conversation.customerPhone,
    body: NON_TEXT_REPLY_BODY,
    agentId: null,
    action: "conversation.non_text_reply",
  });
}

// G1: send the approval result back to the customer who asked for it. The
// approval row carries the originating conversationId/customerPhone/agentId
// (stored when the approval was queued in executeTool). Best-effort: if the
// approval predates the routing columns, or the channel is no longer
// connected, skip with a warning - never fail the owner's approve/reject
// action because the follow-up couldn't be delivered.
export async function sendApprovalFollowUp(args: {
  approvalId: string;
  approved: boolean;
}): Promise<void> {
  // Approval + conversation lookups cross tenants: bypass context; the send
  // itself re-enters the tenant context inside sendAgentMessage.
  await withSystemContext(async () => {
    await sendApprovalFollowUpInner(args);
  });
}

async function sendApprovalFollowUpInner(args: {
  approvalId: string;
  approved: boolean;
}): Promise<void> {
  const approval = await prisma.approval.findUnique({
    where: { id: args.approvalId },
  });
  if (!approval) return;
  // SEC-4 (PRD 16) amendment 2026-11-28: no approval follow-up for a suspended
  // tenant. Checked before the channel lookup so nothing is even resolved.
  if (!(await tenantActive(approval.tenantId))) return;
  if (!approval.conversationId || !approval.customerPhone) {
    console.warn(
      `[approval-followup] approval ${approval.id} has no conversation routing - skipping customer reply`
    );
    return;
  }

  const resolved = await resolveConnectedChannel(approval.conversationId);
  if (!resolved) {
    console.warn(
      `[approval-followup] conversation ${approval.conversationId} channel not connected - skipping customer reply`
    );
    return;
  }

  const body = args.approved
    ? `Pemilik sudah menyetujui permintaan Anda. ${describeApprovalChange(approval.proposedAfter)}`
    : "Maaf, pemilik belum menyetujui permintaan Anda. Ada yang bisa saya bantu lainnya?";

  const templateName = process.env.WHATSAPP_APPROVAL_TEMPLATE || undefined;

  await sendAgentMessage({
    channel: resolved.channel,
    conversationId: resolved.conversationId,
    customerPhone: resolved.customerPhone,
    body,
    agentId: approval.agentId,
    action: args.approved
      ? "conversation.approval_approved"
      : "conversation.approval_rejected",
    templateName,
    auditAfter: { approvalId: approval.id, approved: args.approved },
  });
}

// Render a short, human-readable summary of the approved change from the
// approval's proposedAfter JSON. Keeps the customer message useful without
// leaking internal field names or raw params. Narrows the JsonValue via Zod
// (no `as` casts).
const proposedAfterSchema = z.record(z.unknown());

function describeApprovalChange(proposedAfter: Prisma.JsonValue): string {
  const parsed = proposedAfterSchema.safeParse(proposedAfter);
  if (!parsed.success) return "";
  const obj = parsed.data;
  // Common write shapes carry either a `status` (order.cancel) or a
  // `quantity`/`price` (inventory/product update). Surface at most one.
  if (typeof obj.status === "string") return `Status: ${obj.status}.`;
  if (typeof obj.quantity === "number") return `Stok diperbarui menjadi ${obj.quantity}.`;
  if (typeof obj.price === "string") return `Harga diperbarui menjadi ${obj.price}.`;
  return "";
}

