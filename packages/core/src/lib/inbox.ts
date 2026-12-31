import { Prisma } from "@prisma/client";
import type { Conversation, Message } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import { HttpError } from "@attcos/core/lib/queries";
import { logAction } from "@attcos/core/lib/audit";
import { checkMediaQuota } from "@attcos/core/lib/media-quota";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { sendInboundPush } from "@attcos/core/lib/push-notify";
import { enqueueOutbound, awaitOutbound } from "@attcos/core/lib/outbox";
import {
  ensureInitialDeal,
  setConversationStage,
  setDealValue,
} from "@attcos/core/lib/pipeline";
import type { InboundMessage, InboundKind } from "@attcos/core/types/whatsapp";
import type { MessageReplyPreview } from "@attcos/core/types/inbox";
import { events } from "@attcos/core/lib/events";

// Inbox domain logic shared by the dashboard routes and the webhook ingest
// path (SDD §4.9). Tenant is always passed explicitly - never inferred from
// message content.

// 24h customer-service window for Cloud API free-form replies (FR-MS-003).
// Baileys has no such restriction. Shared with src/lib/agent-outbox.ts.
export const CLOUD_API_WINDOW_MS = 24 * 60 * 60 * 1000;

// Upsert Contact (tenantId+phone unique) and Conversation
// (tenantId+phone+channelId unique - PRD 29 section 6.2: ONE thread per
// customer per channel, bound at birth; a customer on a second channel
// opens a second thread), then stamp lastMessageAt. Returns the
// conversation row + whether it was newly created (so callers can fire a
// `conversation.new` scenario trigger only on the first inbound, not on
// every subsequent message to an existing thread). Race-safe: if two
// first-messages arrive concurrently, the unique constraint makes one create
// fail P2002 and fall through to an update as existing. Used by the webhook
// for inbound, the campaign engine, and sendHumanReply for outbound (all bump
// lastMessageAt).
export async function findOrCreateConversation(
  tenantId: string,
  channelId: string,
  customerPhone: string
): Promise<{ conversation: Conversation; created: boolean }> {
  const contact = await prisma.contact.upsert({
    where: { tenantId_phone: { tenantId, phone: customerPhone } },
    update: {},
    create: { tenantId, phone: customerPhone },
  });

  const existing = await prisma.conversation.findUnique({
    where: {
      tenantId_customerPhone_channelId: { tenantId, customerPhone, channelId },
    },
  });
  if (existing) {
    const conversation = await prisma.conversation.update({
      where: { id: existing.id },
      data: {
        lastMessageAt: new Date(),
        contactId: contact.id,
        // channelId is immutable per thread (PRD 29 section 6.2) - never
        // rewritten here; replies always go out the thread's own channel.
        // Auto session close (PRD 03 amendment 2026-11-11) may have RESOLVED
        // this chat; a new customer message reopens it. PENDING is a human
        // judgment and stays untouched.
        ...(existing.status === "RESOLVED" ? { status: "OPEN" } : {}),
      },
    });
    return { conversation, created: false };
  }

  try {
    const conversation = await prisma.conversation.create({
      data: {
        tenantId,
        channelId,
        customerPhone,
        contactId: contact.id,
        lastMessageAt: new Date(),
      },
    });
    // New lead -> a card on the pipeline's first stage. Guarded: a pipeline
    // write must never block an inbound ingest or an API send.
    await ensureInitialDeal({
      tenantId,
      conversationId: conversation.id,
    }).catch((err: unknown) => {
      console.error(
        `[inbox] initial pipeline deal failed for conversation ${conversation.id}:`,
        err
      );
    });
    return { conversation, created: true };
  } catch (err) {
    // Raced with another first-message for the same customer: the unique
    // constraint fired. Treat as existing - update and report created=false.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const conversation = await prisma.conversation.update({
        where: {
          tenantId_customerPhone_channelId: { tenantId, customerPhone, channelId },
        },
        data: { lastMessageAt: new Date(), contactId: contact.id },
      });
      return { conversation, created: false };
    }
    throw err;
  }
}

// LID reconciliation (2026-11-22 incident): a chat whose first message(s)
// arrived as "<lid>@lid" with no remoteJidAlt created a LID-keyed thread
// even though the person's digits thread existed (or was created later).
// When a lid -> pn mapping is learned, fold the LID thread into the digits
// one: move messages, the deal, reads, tags and the approval link, then
// delete the LID conversation. Deleting cascades ConversationRead,
// ConversationTag, ScenarioRun and the Deal's history rows; those are moved
// first, so only the empty shell drops. Idempotent and safe to re-fire.
export async function reconcileLidConversation(input: {
  tenantId: string;
  channelId: string;
  lidUser: string;
  pnUser: string;
}): Promise<void> {
  return withTenantContext(input.tenantId, async () => {
    const lidPhone = `${input.lidUser}@lid`;
    const lidConv = await prisma.conversation.findUnique({
      where: {
        tenantId_customerPhone_channelId: {
          tenantId: input.tenantId,
          customerPhone: lidPhone,
          channelId: input.channelId,
        },
      },
    });
    if (!lidConv) return;

    const digitsConv = await prisma.conversation.findUnique({
      where: {
        tenantId_customerPhone_channelId: {
          tenantId: input.tenantId,
          customerPhone: input.pnUser,
          channelId: input.channelId,
        },
      },
    });
    if (!digitsConv) {
      // No digits thread yet: the LID thread IS the thread - just rename it.
      await prisma.conversation.update({
        where: { id: lidConv.id },
        data: { customerPhone: input.pnUser },
      });
      await prisma.contact.updateMany({
        where: { tenantId: input.tenantId, phone: lidPhone },
        data: { phone: input.pnUser },
      });
      console.log(
        `[inbox] lid reconciliation: renamed ${lidPhone} -> ${input.pnUser}`
      );
      return;
    }

    await prisma.message.updateMany({
      where: { conversationId: lidConv.id },
      data: { conversationId: digitsConv.id },
    });
    await prisma.approval.updateMany({
      where: { conversationId: lidConv.id },
      data: { conversationId: digitsConv.id },
    }).catch(() => undefined);
    await prisma.scenarioRun.updateMany({
      where: { conversationId: lidConv.id },
      data: { conversationId: digitsConv.id },
    }).catch(() => undefined);
    // ConversationTag is unique per (conversation, tag): move rows that do
    // not collide; colliding + unmentioned ones cascade with the shell.
    const lidTags = await prisma.conversationTag.findMany({
      where: { conversationId: lidConv.id },
      select: { tagId: true },
    });
    for (const t of lidTags) {
      await prisma.conversationTag
        .upsert({
          where: { conversationId_tagId: { conversationId: digitsConv.id, tagId: t.tagId } },
          create: { tenantId: input.tenantId, conversationId: digitsConv.id, tagId: t.tagId },
          update: {},
        })
        .catch(() => undefined);
    }
    // One card per customer (PRD 29 section 6.3): the contact's single deal
    // may point at either thread - re-point it to the surviving digits
    // thread; if that one already holds the card, the unique constraint
    // rejects the move and the empty LID shell cascades away (history rows
    // follow their deal).
    await prisma.deal.updateMany({
      where: { conversationId: lidConv.id },
      data: { conversationId: digitsConv.id },
    }).catch(() => undefined);
    // Digits thread wins: keep its channel/assignment/status. lastMessageAt:
    // max of the two.
    await prisma.conversation.update({
      where: { id: digitsConv.id },
      data: {
        lastMessageAt: new Date(
          Math.max(
            digitsConv.lastMessageAt?.getTime() ?? 0,
            lidConv.lastMessageAt?.getTime() ?? 0
          )
        ),
      },
    });
    await prisma.conversation.delete({ where: { id: lidConv.id } });
    // Two contacts existed (one per identity). The rename only lands when the
    // digits contact does not; otherwise the unique constraint rejects it and
    // the deleteMany below removes the LID shell.
    await prisma.contact.updateMany({
      where: { tenantId: input.tenantId, phone: lidPhone },
      data: { phone: input.pnUser },
    }).catch(() => undefined);
    await prisma.contact.deleteMany({
      where: { tenantId: input.tenantId, phone: lidPhone },
    }).catch(() => undefined);
    console.log(
      `[inbox] lid reconciliation: merged ${lidPhone} into ${input.pnUser}`
    );
  });
}

// Lead source (pipeline revamp 2026-11-16): where a customer came from, e.g.
// "Placement Test" declared by an API integration, an API key name, or
// "Input Manual". An explicit source overwrites; a fallback only fills an
// empty source so the first real origin sticks. Trimmed and capped at 80.
export async function setContactSource(input: {
  tenantId: string;
  phone: string;
  source: string;
  onlyIfEmpty?: boolean;
}): Promise<void> {
  const source = input.source.trim().slice(0, 80);
  if (!source) return;
  await prisma.contact.updateMany({
    where: {
      tenantId: input.tenantId,
      phone: input.phone,
      ...(input.onlyIfEmpty ? { source: null } : {}),
    },
    data: { source },
  });
}

// Manual lead entry from the pipeline board (pipeline revamp 2026-11-16):
// normalize the phone to the same identity the inbox uses, reuse or create the
// thread on the tenant's connected channel, then place the deal and set its
// estimated value. Re-adding an existing number moves that deal instead of
// creating a second conversation (tenantId+customerPhone is unique).
export async function createLead(input: {
  tenantId: string;
  phone: string;
  name?: string;
  stageName: string;
  value?: number;
  // Dashboard sends the session user; the /api/v1 pipeline route has none
  // for API-key callers (PRD 25).
  createdByUserId?: string;
}): Promise<{ conversation: Conversation; created: boolean; dealId: string }> {
  const digits = input.phone.replace(/[^0-9]/g, "");
  // Local Indonesian entry (08xx) -> international (628xx); other countries
  // keep their digits as typed.
  const phone = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
  if (phone.length < 8 || phone.length > 20) {
    throw new HttpError("VALIDATION_ERROR", "Nomor WhatsApp tidak valid.");
  }
  const channel =
    (await prisma.channel.findFirst({
      where: { tenantId: input.tenantId, status: "CONNECTED" },
      orderBy: { createdAt: "asc" },
    })) ??
    (await prisma.channel.findFirst({
      where: { tenantId: input.tenantId },
      orderBy: { createdAt: "asc" },
    }));
  if (!channel) {
    throw new HttpError(
      "VALIDATION_ERROR",
      "Hubungkan saluran WhatsApp terlebih dahulu."
    );
  }

  const { conversation, created } = await findOrCreateConversation(
    input.tenantId,
    channel.id,
    phone
  );
  if (input.name?.trim()) {
    await prisma.contact.update({
      where: { tenantId_phone: { tenantId: input.tenantId, phone } },
      data: { name: input.name.trim() },
    });
  }
  // A manual entry is the declared origin unless the customer already has one.
  await setContactSource({
    tenantId: input.tenantId,
    phone,
    source: "Input Manual",
    onlyIfEmpty: true,
  });
  const placed = await setConversationStage({
    tenantId: input.tenantId,
    conversationId: conversation.id,
    stageName: input.stageName,
    movedByUserId: input.createdByUserId,
    reason: created ? "lead.created" : "lead.updated",
  });
  if (input.value !== undefined) {
    await setDealValue({
      tenantId: input.tenantId,
      conversationId: conversation.id,
      value: input.value,
      movedByUserId: input.createdByUserId,
    });
  }
  return { conversation, created, dealId: placed.dealId };
}

// Shared inbound ingest path (SDD §4.9 / phase 7.4). Both the Cloud API
// webhook and the Baileys socket call this. channelId/tenantId come from the
// resolved channel - never from message content. On a brand-new conversation
// (first inbound from this customer) it emits `conversation.new` so any active
// ON_NEW_CONVERSATION scenarios can start a run - fire-and-forget, never
// blocks the ingest/ACK path.
//
// D3: idempotent. Message carries a partial unique index on
// (tenantId, waMessageId), so a Meta redelivery cannot store a second row;
// the caller is told it was a duplicate and must skip the agent turn.
export type IngestedInbound = {
  message: Message;
  conversationId: string;
  // True when this waMessageId was already stored (provider redelivery).
  duplicate: boolean;
  // True when this inbound created the conversation (first message).
  created: boolean;
};

export async function ingestInboundMessage(
  msg: InboundMessage
): Promise<IngestedInbound> {
  // RLS context (PRD 16 SEC-1): every write below is msg.tenantId's data.
  // Called from the webhook (which also holds the context) and from the
  // Baileys runtime (which does not) - entering it here covers both.
  return withTenantContext(msg.tenantId, async () => {
    const { conversation, created } = await findOrCreateConversation(
      msg.tenantId,
      msg.channelId,
      msg.from
    );
    const { message, duplicate } = await recordInboundMessage({
      tenantId: msg.tenantId,
      conversationId: conversation.id,
      from: msg.from,
      body: msg.body,
      kind: msg.kind,
      waMessageId: msg.waMessageId,
      receivedAt: msg.receivedAt,
      customerName: msg.customerName,
      ...(msg.replyToWaMessageId ? { replyToWaMessageId: msg.replyToWaMessageId } : {}),
      // Media bytes MUST cross this boundary: recordInboundMessage stores
      // them as a MediaAsset and links Message.mediaId. Dropping them here
      // was why inbound photos rendered as "[image]".
      ...(msg.media ? { media: msg.media } : {}),
    });

    // PRD 30: Web Push for a genuinely new inbound message (a redelivery
    // must not re-notify). Fire-and-forget inside this tenant context;
    // sendInboundPush swallows every failure.
    if (!duplicate) {
      void sendInboundPush({
        tenantId: msg.tenantId,
        conversationId: conversation.id,
        channelId: msg.channelId,
        customerPhone: msg.from,
        customerName: msg.customerName,
        body: msg.body,
      }).catch(() => undefined);
    }

    // The trigger fires only for a genuinely new message on a genuinely new
    // conversation - a redelivery must never start a second scenario run.
    if (created && !duplicate) {
      events.conversationNew.emit({
        tenantId: msg.tenantId,
        conversationId: conversation.id,
        channelId: msg.channelId,
        customerPhone: msg.from,
        customerName: msg.customerName,
      });
    }

    // Every stored inbound can resume a scenario menu waiting for a choice.
    if (!duplicate) {
      events.conversationInbound.emit({
        tenantId: msg.tenantId,
        conversationId: conversation.id,
        messageId: message.id,
        body: msg.body,
        kind: msg.kind,
        ...(msg.interactive ? { interactive: msg.interactive } : {}),
        customerPhone: msg.from,
        customerName: msg.customerName,
      });
    }

    return { message, conversationId: conversation.id, duplicate, created };
  });
}

// Persist an inbound customer message. direction=INBOUND, senderType=CUSTOMER.
// `receivedAt` is the WhatsApp timestamp (not server now()) so the inbox shows
// the real message time. D3: returns { duplicate: true } with the already
// stored row when the (tenantId, waMessageId) unique index rejects a
// redelivery instead of throwing.
export async function recordInboundMessage(input: {
  tenantId: string;
  conversationId: string;
  from: string;
  body: string;
  kind: InboundKind;
  waMessageId: string;
  receivedAt: Date;
  customerName?: string;
  replyToWaMessageId?: string;
  media?: { bytes: Buffer; mimeType: string };
}): Promise<{ message: Message; duplicate: boolean }> {
  let mediaId: string | null = null;
  let replyToId: string | null = null;
  try {
    // Inbound image bytes become a MediaAsset; the Message links it via
    // mediaId so the inbox renders the photo. A failed download keeps the
    // "[image]" placeholder body.
    // Plan gate (owner request 2026-12-14): a tenant over its
    // mediaBytesLimit stores no new inbound media - the customer image is
    // dropped (the text body keeps flowing) instead of silently pushing the
    // tenant further over the quota. Uploads were already blocked at the
    // limit; this closes the inbound bypass that could deadlock the tenant.
    if (input.media) {
      const quota = await checkMediaQuota(input.tenantId, input.media.bytes.length);
      if (quota.allowed) {
        const asset = await prisma.mediaAsset.create({
          data: {
            tenantId: input.tenantId,
            mimeType: input.media.mimeType,
            byteSize: input.media.bytes.length,
            data: input.media.bytes,
          },
        });
        mediaId = asset.id;
      } else {
        console.warn(
          `[inbox] inbound media dropped for tenant ${input.tenantId}: quota ${quota.used}/${quota.limit}`
        );
      }
    }
    if (input.replyToWaMessageId) {
      const target = await prisma.message.findFirst({
        where: {
          tenantId: input.tenantId,
          conversationId: input.conversationId,
          waMessageId: input.replyToWaMessageId,
        },
        select: { id: true },
      });
      replyToId = target?.id ?? null;
    }
    const body = input.body || (mediaId ? "" : "[image]");
    const message = await prisma.message.create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        direction: "INBOUND",
        senderType: "CUSTOMER",
        body,
        replyToId,
        // Map the lowercase wire form onto the Prisma enum (no string→enum cast).
        kind:
          input.kind === "text"
            ? "TEXT"
            : input.kind === "media"
              ? "MEDIA"
              : "OTHER",
        waMessageId: input.waMessageId,
        mediaId,
        createdAt: input.receivedAt,
      },
    });

    // If the contact has no name yet, fill it from the inbound payload.
    if (input.customerName) {
      await prisma.contact.updateMany({
        where: { tenantId: input.tenantId, phone: input.from, name: null },
        data: { name: input.customerName },
      });
    }

    return { message, duplicate: false };
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      // M7: Meta redelivers webhooks routinely - the asset created above has
      // no message to attach to, so delete it instead of leaking a <=10 MB
      // orphan on every redelivery.
      if (mediaId) {
        await prisma.mediaAsset
          .delete({ where: { id: mediaId } })
          .catch(() => undefined);
      }
      const existing = await prisma.message.findFirst({
        where: { tenantId: input.tenantId, waMessageId: input.waMessageId },
        orderBy: { createdAt: "asc" },
      });
      if (existing) return { message: existing, duplicate: true };
    }
    throw err;
  }
}

// Persist an outbound message sent by a human (dashboard reply). Caller is
// responsible for actually sending via the provider; this only records it.
export async function recordOutboundMessage(input: {
  tenantId: string;
  conversationId: string;
  // The JWT user behind a human send; null for automation sends (API keys,
  // PRD 24) that carry no user identity.
  senderUserId?: string;
  // Who sent it: HUMAN for dashboard replies, API for outbound messaging API
  // sends (PRD 24 amendment 2026-11-15 - the inbox labels them differently).
  senderType?: "HUMAN" | "API";
  body: string;
  waMessageId?: string;
  isInternal?: boolean;
  kind?: "TEXT" | "MEDIA";
  mediaId?: string;
  filename?: string;
  replyToId?: string;
  // WhatsApp timestamp for messages recorded from the paired phone (the
  // Baileys echo path); dashboard/API sends keep now().
  createdAt?: Date;
}): Promise<Message> {
  // Owner report 2026-12-03: on Baileys the WhatsApp echo of our own send
  // usually lands BEFORE the caller records the row (proven on live data:
  // 27 of 36 recent human replies were echo-recorded), and the partial
  // unique index on (tenantId, waMessageId) then rejected the caller's
  // insert with P2002 - the dashboard replied 500 "Gagal mengirim balasan"
  // while the message WAS sent. Recording is idempotent instead: on the
  // duplicate, return the row that already exists.
  return prisma.message
    .create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        direction: "OUTBOUND",
        senderType: input.senderType ?? "HUMAN",
        senderUserId: input.senderUserId ?? null,
        body: input.body,
        waMessageId: input.waMessageId,
        isInternal: input.isInternal ?? false,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.mediaId ? { mediaId: input.mediaId } : {}),
        ...(input.filename ? { filename: input.filename } : {}),
        ...(input.replyToId ? { replyToId: input.replyToId } : {}),
      },
    })
    .catch(async (err: unknown) => {
      if (
        input.waMessageId &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const existing = await prisma.message.findFirst({
          where: { tenantId: input.tenantId, waMessageId: input.waMessageId },
          orderBy: { createdAt: "desc" },
        });
        if (existing) {
          // The echo row has no author; this caller knows who sent it. Stamp
          // the user so the thread shows the staff name, not a bare bubble.
          // Same for the quoted reply target when the echo raced the send.
          const data: { senderUserId?: string; replyToId?: string } = {};
          if (input.senderUserId && !existing.senderUserId) {
            data.senderUserId = input.senderUserId;
          }
          if (input.replyToId && !existing.replyToId) {
            data.replyToId = input.replyToId;
          }
          if (Object.keys(data).length > 0) {
            return prisma.message.update({
              where: { id: existing.id },
              data,
            });
          }
          return existing;
        }
      }
      throw err;
    });
}

// Assign a conversation to an agent OR a human user, enforcing the
// assignedAgentId XOR assigneeUserId invariant (one or the other, not both).
// Assigning to a human stands the AI down (FR-AS-003, FR-HD-001). Passing
// both null clears the assignment. Passing both non-null throws.
export async function assignConversation(
  conversationId: string,
  tenantId: string,
  assignment: { agentId?: string | null; userId?: string | null }
): Promise<Conversation> {
  const { agentId, userId } = assignment;
  if (agentId && userId) {
    throw new HttpError(
      "VALIDATION_ERROR",
      "Tetapkan ke agent atau user, tidak keduanya."
    );
  }

  const existing = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId },
  });
  if (!existing) {
    throw new HttpError("NOT_FOUND", "Percakapan tidak ditemukan.");
  }

  const data: Prisma.ConversationUpdateInput = {};
  if (agentId !== undefined) {
    data.assignedAgent = agentId ? { connect: { id: agentId } } : { disconnect: true };
    data.assignee = { disconnect: true };
  }
  if (userId !== undefined) {
    data.assignee = userId ? { connect: { id: userId } } : { disconnect: true };
    data.assignedAgent = { disconnect: true };
  }

  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data,
  });

  // ON_HANDOFF scenarios (owner request 2026-11-18): a transfer to a human
  // fires the trigger. Only a real human assignment counts - clearing an
  // assignment or assigning an AI agent never fires it. Fire-and-forget.
  if (userId) {
    const contact = await prisma.contact.findFirst({
      where: { tenantId, id: conv.contactId ?? undefined },
      select: { name: true },
    });
    events.conversationHandoff.emit({
      tenantId,
      conversationId,
      assigneeUserId: userId,
      customerPhone: conv.customerPhone,
      customerName: contact?.name ?? undefined,
    });
  }

  await logAction({
    tenantId,
    agentId: conv.assignedAgentId,
    action: "conversation.assign",
    entityType: "Conversation",
    entityId: conversationId,
    approvalStatus: "NONE",
    customerPhone: conv.customerPhone,
    afterValue: {
      assignedAgentId: conv.assignedAgentId,
      assigneeUserId: conv.assigneeUserId,
    },
  });

  return conv;
}

// Send a human reply from the inbox: enforce the 24h window for Cloud API,
// send via the channel's provider, persist the outbound Message, and audit.
// With `mediaId` + `filename` set, the reply is a document send: `body`
// becomes the caption and the Message row is recorded with kind MEDIA.
// PRD 28 Part A: `channelOverrideId` is the staff-picked reply channel
// (stored on Conversation.settings.replyChannelId by the selector). It
// must belong to the same tenant and be CONNECTED; the 24h window check
// runs against the OVERRIDDEN channel (that is the channel that dials).
export async function sendHumanReply(input: {
  conversationId: string;
  tenantId: string;
  userId: string;
  body: string;
  mediaId?: string;
  filename?: string;
  channelOverrideId?: string;
  replyToId?: string;
}): Promise<Message & { replyTo: MessageReplyPreview | null }> {
  const conv = await prisma.conversation.findFirst({
    where: { id: input.conversationId, tenantId: input.tenantId },
    include: { channel: true },
  });
  if (!conv) {
    throw new HttpError("NOT_FOUND", "Percakapan tidak ditemukan.");
  }

  // Quoted reply target must belong to this tenant and conversation, and a
  // private note cannot be quoted to the customer.
  const replyTarget = input.replyToId
    ? await prisma.message.findFirst({
        where: {
          id: input.replyToId,
          tenantId: input.tenantId,
          conversationId: input.conversationId,
          isInternal: false,
        },
        select: {
          id: true,
          body: true,
          direction: true,
          senderType: true,
          waMessageId: true,
          kind: true,
          mediaId: true,
          filename: true,
          senderUser: { select: { name: true, email: true } },
        },
      })
    : null;
  if (input.replyToId && !replyTarget) {
    throw new HttpError("VALIDATION_ERROR", "Pesan yang dibalas tidak ditemukan.");
  }

  let sendChannel = conv.channel;
  if (input.channelOverrideId && input.channelOverrideId !== conv.channelId) {
    const override = await prisma.channel.findFirst({
      where: {
        id: input.channelOverrideId,
        tenantId: input.tenantId,
        status: "CONNECTED",
      },
    });
    if (!override) {
      throw new HttpError(
        "VALIDATION_ERROR",
        "Saluran pilihan tidak tersedia - pilih saluran lain atau gunakan saluran percakapan."
      );
    }
    sendChannel = override;
  }

  // 24h customer-service window - Cloud API only (FR-MS-003). Checked
  // against the channel that will actually dial. Message rows carry no
  // channelId, so the window is measured on the conversation's last inbound
  // (the override is a same-tenant, CONNECTED channel - an out-of-window
  // pick still fails here rather than at the provider).
  if (sendChannel.provider === "CLOUD_API") {
    const lastInbound = await prisma.message.findFirst({
      where: { conversationId: input.conversationId, direction: "INBOUND" },
      orderBy: { createdAt: "desc" },
    });
    const withinWindow =
      !!lastInbound &&
      Date.now() - lastInbound.createdAt.getTime() <= CLOUD_API_WINDOW_MS;
    if (!withinWindow) {
      throw new HttpError(
        "VALIDATION_ERROR",
        "Jendela 24 jam telah tutup. Gunakan template yang disetujui untuk pesan proaktif."
      );
    }
  }

  // Phase 6: the dashboard holds no socket - the send goes through the
  // worker's outbox. The bounded await keeps this function's old
  // synchronous contract: throw on failure, Message row only on success.
  const outboxId = await enqueueOutbound({
    tenantId: input.tenantId,
    channelId: sendChannel.id,
    to: conv.customerPhone,
    ...(input.body ? { body: input.body } : {}),
    ...(input.mediaId ? { mediaId: input.mediaId } : {}),
    ...(input.filename ? { filename: input.filename } : {}),
    ...(replyTarget?.waMessageId
      ? {
          replyToWaMessageId: replyTarget.waMessageId,
          replyToFromMe: replyTarget.direction === "OUTBOUND",
          replyToBody: replyTarget.body,
        }
      : {}),
    source: "REPLY",
  });
  const result = await awaitOutbound(outboxId);
  if (result.status !== "SENT") {
    throw new HttpError("INTERNAL_ERROR", result.error ?? "Gagal mengirim balasan.");
  }

  const message = await recordOutboundMessage({
    tenantId: input.tenantId,
    conversationId: input.conversationId,
    senderUserId: input.userId,
    body: input.body,
    waMessageId: result.waMessageId ?? undefined,
    ...(input.mediaId
      ? { kind: "MEDIA" as const, mediaId: input.mediaId, filename: input.filename }
      : {}),
    ...(replyTarget ? { replyToId: replyTarget.id } : {}),
  });

  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { lastMessageAt: new Date() },
  });

  // Minimal audit row for human outbound (full audit layer is Phase 5).
  await logAction({
    tenantId: input.tenantId,
    agentId: null,
    action: "conversation.human_reply",
    entityType: "Message",
    entityId: message.id,
    approvalStatus: "NONE",
    customerPhone: conv.customerPhone,
    afterValue: {
      body: input.body,
      waMessageId: result.waMessageId,
      replyToId: replyTarget?.id ?? null,
    },
  });

  const replyTo: MessageReplyPreview | null = replyTarget
    ? {
        id: replyTarget.id,
        body: replyTarget.body,
        direction: replyTarget.direction,
        senderType: replyTarget.senderType,
        senderUserName:
          replyTarget.senderUser?.name ?? replyTarget.senderUser?.email ?? null,
        kind: replyTarget.kind,
        mediaId: replyTarget.mediaId,
        filename: replyTarget.filename,
      }
    : null;

  return { ...message, replyTo };
}
