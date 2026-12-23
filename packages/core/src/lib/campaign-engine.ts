import type { Campaign, MediaAsset } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import {
  withSystemContext,
  withTenantContext,
} from "@attcos/core/lib/tenant-context";
import { tenantActive } from "@attcos/core/lib/tenant-status";
import { findOrCreateConversation, CLOUD_API_WINDOW_MS } from "@attcos/core/lib/inbox";
import { getProvider } from "@attcos/core/lib/whatsapp-provider";
import { publicMediaUrl } from "@attcos/core/lib/media-url";
import { logAction } from "@attcos/core/lib/audit";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import {
  nextCampaignOccurrence,
  nextIntervalOccurrence,
  scheduleTz,
  type ScheduleConfig,
} from "@attcos/core/lib/campaign-schedule";

// Campaign engine (feature plan 2026-11-01, section 3.5). Called every minute
// by the scheduler under withSystemLock("campaign-tick", 300, ...) - the same
// crash-safe pattern the scenario engine uses: all state lives in rows
// (CampaignRun + CampaignMessage.scheduledFor), never in memory.
//
// Delivery model (owner correction 2026-12-08): fire, wait the gap, fire,
// wait - a strictly sequential per-run loop, NOT a minute-batched drain. The
// tick only STARTS a run's loop (one per run per process, guarded by
// activeRuns); the loop then claims the next PENDING row, sends it, waits
// delaySeconds (or a fresh random draw between delaySeconds and
// delayMaxSeconds when that is set), and repeats. A worker restart kills the
// loop; the next tick resets a stray SENDING row and starts it again from the
// next PENDING row.
//
// Concurrency: the system lock serializes ticks across instances. COR-1
// (PRD 16): each row is claimed atomically (PENDING -> SENDING via updateMany)
// BEFORE the provider call, and stale SENDING rows are reset to PENDING at
// tick start - the only surviving duplicate window is a crash between the
// provider send and the SENT mark, the accepted edge of at-least-once
// delivery.

const FIRE_CAMPAIGNS_PER_TICK = 5;
const CLOSE_RUNS_PER_TICK = 20;
// A SENDING row older than this is treated as abandoned by a crashed worker
// and recovered; live sends keep their lease.
const STALE_SENDING_MS = 10 * 60 * 1000;
// Safety net, never a silent drop: a fire whose audience exceeds this creates
// a truncated run plus an audit row. UMKM contact lists sit far below it.
const MAX_RECIPIENTS_PER_FIRE = 5000;

// Runs whose delivery loop is alive in THIS process. One loop per run; rows
// are also claimed atomically, so even a stray second loop cannot double-send.
const activeRuns = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The gap AFTER a send: fixed delaySeconds, or a fresh uniform draw between
// delaySeconds and delayMaxSeconds (both inclusive) when a max is set.
function gapMs(campaign: { delaySeconds: number; delayMaxSeconds: number | null }): number {
  const min = Math.max(1, campaign.delaySeconds);
  const max = campaign.delayMaxSeconds;
  if (max === null || max <= min) return min * 1000;
  const span = max - min;
  return (min + Math.floor(Math.random() * (span + 1))) * 1000;
}

export async function processCampaigns(): Promise<void> {
  // Recover only stale SENDING rows. A live loop in another worker holds a
  // fresh lease; resetting every SENDING row would let two workers send the
  // same recipient twice.
  const staleBefore = new Date(Date.now() - STALE_SENDING_MS);
  await withSystemContext(async () =>
    prisma.campaignMessage.updateMany({
      where: {
        status: "SENDING",
        OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore } }],
      },
      data: { status: "PENDING", claimedAt: null },
    })
  );
  await fireDueCampaigns();
  await startDueRuns();
  await closeFinishedRuns();
}

// ─────────────────────────── Fire ───────────────────────────

async function fireDueCampaigns(): Promise<void> {
  const due = await withSystemContext(async () =>
    prisma.campaign.findMany({
      where: { status: "ACTIVE", nextRunAt: { lte: new Date() } },
      take: FIRE_CAMPAIGNS_PER_TICK,
      orderBy: { nextRunAt: "asc" },
    })
  );
  for (const campaign of due) {
    await withTenantContext(campaign.tenantId, () =>
      fireCampaign(campaign)
    ).catch((err: unknown) => {
      console.error(`[campaign] fire failed for ${campaign.id}:`, err);
    });
  }
}

async function fireCampaign(campaign: Campaign): Promise<void> {
  // SEC-4 (PRD 16): a suspended tenant's campaigns do not fire. Marked with
  // autoPaused so tenant activation resumes exactly these.
  if (!(await tenantActive(campaign.tenantId))) {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "PAUSED", autoPaused: true },
    });
    await logAction({
      tenantId: campaign.tenantId,
      agentId: null,
      action: "campaign.paused_suspension",
      entityType: "Campaign",
      entityId: campaign.id,
      approvalStatus: "NONE",
      afterValue: { reason: "Tenant dinonaktifkan." },
    });
    return;
  }

  // Plan gate (PRD 13): downgraded tenants must not keep firing. Pausing is
  // deliberate - the campaign stays visible and can be reactivated after an
  // upgrade. Queued rows from earlier fires are SKIPPED at deliver time so
  // the run closes (PRD 14 amendment 2026-11-28).
  const entitlements = await getTenantEntitlements(campaign.tenantId);
  if (!entitlements.features.includes("campaigns")) {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "PAUSED" },
    });
    await logAction({
      tenantId: campaign.tenantId,
      agentId: null,
      action: "campaign.paused_plan",
      entityType: "Campaign",
      entityId: campaign.id,
      approvalStatus: "NONE",
      afterValue: { reason: "Fitur kampanye tidak aktif di paket tenant." },
    });
    return;
  }

  // PRD 28 Part D1: a campaign whose channel is gone or disconnected must
  // AUTO-PAUSE instead of firing a run where every recipient fails with
  // channel_missing_or_disconnected. autoPaused so the list card can show
  // "Dijeda otomatis - saluran terputus" and reactivation is one click
  // after reconnecting.
  const fireChannel = await prisma.channel.findUnique({
    where: { id: campaign.channelId },
  });
  if (!fireChannel || fireChannel.status !== "CONNECTED") {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "PAUSED", autoPaused: true },
    });
    await logAction({
      tenantId: campaign.tenantId,
      agentId: null,
      action: "campaign.paused_channel",
      entityType: "Campaign",
      entityId: campaign.id,
      approvalStatus: "NONE",
      afterValue: {
        reason: fireChannel
          ? `Saluran ${fireChannel.label} terputus.`
          : "Saluran kampanye sudah dihapus.",
      },
    });
    return;
  }

  const now = new Date();
  const tz = scheduleTz();
  const config = campaign.scheduleConfig as ScheduleConfig;

  // Resolve the audience for THIS fire (round-1 decision: ALL/CATEGORY/TAGS
  // resolve fresh; MANUAL is the stored snapshot).
  const recipients = await resolveAudience(campaign);
  const truncated = recipients.length > MAX_RECIPIENTS_PER_FIRE;

  const run = await prisma.$transaction(async (tx) => {
    const created = await tx.campaignRun.create({
      data: { tenantId: campaign.tenantId, campaignId: campaign.id },
    });

    if (recipients.length > 0) {
      const rows = (truncated ? recipients.slice(0, MAX_RECIPIENTS_PER_FIRE) : recipients).map(
        (contact, i) => ({
          tenantId: campaign.tenantId,
          runId: created.id,
          contactId: contact.id,
          phone: contact.phone,
          scheduledFor: new Date(now.getTime() + i * campaign.delaySeconds * 1000),
        })
      );
      await tx.campaignMessage.createMany({ data: rows });
    }

    // Stamp the fire and compute the next slot. ONCE campaigns complete at
    // fire time; their pending rows still drain (deliveries key off the rows,
    // and COMPLETED ≠ PAUSED in the pause check).
    // H2: run + rows + stamp are ONE transaction - a crash can never leave
    // nextRunAt in the past with rows already created (a re-fire of the blast).
    let next: Date | null;
    if (campaign.scheduleKind === "ONCE") {
      next = null;
    } else if (campaign.scheduleKind === "INTERVAL") {
      next = nextIntervalOccurrence(now, config.everyDays ?? 1, tz);
    } else {
      next = nextCampaignOccurrence(campaign.scheduleKind, config, now, tz);
    }
    await tx.campaign.update({
      where: { id: campaign.id },
      data: {
        lastRunAt: now,
        nextRunAt: next,
        status: campaign.scheduleKind === "ONCE" ? "COMPLETED" : "ACTIVE",
      },
    });
    return created;
  });

  await logAction({
    tenantId: campaign.tenantId,
    agentId: null,
    action: "campaign.fire",
    entityType: "CampaignRun",
    entityId: run.id,
    approvalStatus: "NONE",
    afterValue: {
      campaign: campaign.name,
      recipients: Math.min(recipients.length, MAX_RECIPIENTS_PER_FIRE),
      totalAudience: recipients.length,
      truncated,
    },
  });
}

async function resolveAudience(campaign: Campaign) {
  const where =
    campaign.audience === "ALL"
      ? { tenantId: campaign.tenantId }
      : campaign.audience === "CATEGORY"
        ? { tenantId: campaign.tenantId, categories: { some: { categoryId: { in: campaign.categoryIds } } } }
        : campaign.audience === "TAGS"
          ? { tenantId: campaign.tenantId, tags: { some: { tagId: { in: campaign.tagIds } } } }
          : { tenantId: campaign.tenantId, id: { in: campaign.contactIds } };
  return prisma.contact.findMany({
    where,
    select: { id: true, phone: true },
    orderBy: { createdAt: "asc" },
  });
}

// ─────────────────────────── Deliver ───────────────────────────

// Start a sequential loop for every run that has a due PENDING row and no
// live loop in this process. The tick only launches; the loop owns pacing.
async function startDueRuns(): Promise<void> {
  const dueRows = await withSystemContext(async () =>
    prisma.campaignMessage.findMany({
      where: { status: "PENDING", scheduledFor: { lte: new Date() } },
      select: { runId: true, tenantId: true },
      take: 500,
    })
  );
  const runsById = new Map<string, string>();
  for (const row of dueRows) {
    if (!runsById.has(row.runId)) runsById.set(row.runId, row.tenantId);
  }
  for (const [runId, tenantId] of runsById) {
    if (activeRuns.has(runId)) continue;
    activeRuns.add(runId);
    void drainRunLoop(runId, tenantId);
  }
}

async function drainRunLoop(runId: string, tenantId: string): Promise<void> {
  try {
    const run = await withSystemContext(() =>
      prisma.campaignRun.findUnique({
        where: { id: runId },
        include: { campaign: true },
      })
    );
    if (!run) return;
    // Owner request 2026-12-14 (plan enforcement audit): re-check the plan at
    // deliver time, not only at fire time. A tenant downgraded between fire
    // and delivery pauses here; the per-row PAUSED check then ends the queued
    // rows as SKIPPED, so the run closes instead of delivering a premium
    // feature the tenant no longer has.
    if (run.campaign.status !== "PAUSED") {
      const entitlements = await getTenantEntitlements(tenantId);
      if (!entitlements.features.includes("campaigns")) {
        await prisma.campaign.update({
          where: { id: run.campaignId },
          data: { status: "PAUSED" },
        });
        await logAction({
          tenantId,
          agentId: null,
          action: "campaign.paused_plan",
          entityType: "Campaign",
          entityId: run.campaignId,
          approvalStatus: "NONE",
          afterValue: { reason: "Fitur kampanye tidak aktif di paket tenant (deliver-time)." },
        });
      }
    }
    // Media bytes are loaded once per asset per run (a blast reuses the same
    // images; 5 MB x 50 recipients must not become 50 reads).
    const assetCache = new Map<string, MediaAsset | null>();
    const asset = async (id: string): Promise<MediaAsset | null> => {
      if (!assetCache.has(id)) {
        const found = await prisma.mediaAsset
          .findUnique({ where: { id } })
          .catch(() => null);
        assetCache.set(id, found);
      }
      return assetCache.get(id) ?? null;
    };
    for (;;) {
      const row = await withSystemContext(() =>
        prisma.campaignMessage.findFirst({
          where: { runId, status: "PENDING" },
          orderBy: { scheduledFor: "asc" },
          select: { id: true, tenantId: true, runId: true, phone: true },
        })
      );
      if (!row) break;
      await withTenantContext(tenantId, () =>
        deliverOne(row, asset)
      ).catch((err: unknown) => {
        console.error(`[campaign] deliver failed for ${row.id}:`, err);
      });
      // No trailing gap: only wait when another row is still queued.
      const more = await withSystemContext(() =>
        prisma.campaignMessage.findFirst({
          where: { runId, status: "PENDING" },
          select: { id: true },
        })
      );
      if (!more) break;
      await sleep(gapMs(run.campaign));
    }
  } catch (err) {
    console.error(`[campaign] run loop ${runId} crashed:`, err);
  } finally {
    activeRuns.delete(runId);
  }
}

async function deliverOne(
  row: {
    id: string;
    tenantId: string;
    runId: string;
    phone: string;
  },
  asset: (id: string) => Promise<MediaAsset | null>
): Promise<void> {
  // COR-1 (PRD 16): atomic claim before any provider call. If the claim
  // affects zero rows, another tick instance already owns this row.
  const claimed = await prisma.campaignMessage.updateMany({
    where: { id: row.id, status: "PENDING" },
    data: { status: "SENDING", claimedAt: new Date() },
  });
  if (claimed.count !== 1) return;

  // SEC-4 (PRD 16) + PRD 14 amendment 2026-11-28: a suspended tenant sends
  // nothing AND the row reaches a terminal state (SKIPPED), so the run closes
  // instead of ping-ponging PENDING forever. Re-activation resumes the
  // campaign, not these rows.
  if (!(await tenantActive(row.tenantId))) {
    await mark(row.id, "SKIPPED", "tenant_suspended");
    return;
  }

  const run = await prisma.campaignRun.findUniqueOrThrow({
    where: { id: row.runId },
    include: { campaign: true },
  });
  const campaign = run.campaign;

  // PRD 14 amendment 2026-11-28 (supersedes the old hold-forever rule): a
  // PAUSED campaign (plan feature lost or suspension) ends its queued rows as
  // SKIPPED with a reason, so closeFinishedRuns closes the run. The pause
  // itself is audited once at fire time (campaign.paused_*), not per row.
  if (campaign.status === "PAUSED") {
    await mark(row.id, "SKIPPED", "campaign_paused");
    return;
  }

  // Re-check the plan for every recipient: a downgrade during a long-paced run
  // must stop the remaining deliveries, not only the next run.
  const entitlements = await getTenantEntitlements(row.tenantId);
  if (!entitlements.features.includes("campaigns")) {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "PAUSED" },
    });
    await logAction({
      tenantId: row.tenantId,
      agentId: null,
      action: "campaign.paused_plan",
      entityType: "Campaign",
      entityId: campaign.id,
      approvalStatus: "NONE",
      afterValue: { reason: "Fitur kampanye tidak aktif di paket tenant (deliver-time)." },
    });
    await mark(row.id, "SKIPPED", "campaign_plan_disabled");
    return;
  }

  // Resolve the channel fresh - a disconnected or deleted channel fails this
  // recipient with a reason, never the whole tick.
  const channel = await prisma.channel.findUnique({ where: { id: campaign.channelId } });
  if (!channel || channel.status !== "CONNECTED") {
    await mark(row.id, "FAILED", "channel_missing_or_disconnected");
    return;
  }
  const provider = getProvider(channel);

  // The conversation for (channel, phone) - replies land in the shared inbox.
  const { conversation } = await findOrCreateConversation(
    row.tenantId,
    channel.id,
    row.phone
  );

  try {
    if (campaign.sendKind === "META_TEMPLATE" && channel.provider === "CLOUD_API") {
      // Decision 2.11: the only content that reaches out-of-window recipients
      // on the official channel. Meta-template campaigns on Baileys send the
      // snapshot body instead (the provider's sendTemplate would send the
      // template NAME as text).
      const result = await provider.sendTemplate({
        to: row.phone,
        templateName: campaign.metaName ?? "",
        languageCode: campaign.metaLanguage ?? "id",
      });
      await recordOutbound({
        tenantId: row.tenantId,
        conversationId: conversation.id,
        body: campaign.body,
        waMessageId: result.waMessageId,
      });
      await mark(row.id, "SENT", undefined, result.waMessageId);
      return;
    }

    if (campaign.sendKind === "BODY" && channel.provider === "CLOUD_API") {
      // Free-form on the official channel: only inside the 24h window.
      const lastInbound = await prisma.message.findFirst({
        where: { conversationId: conversation.id, tenantId: row.tenantId, direction: "INBOUND" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      const withinWindow =
        !!lastInbound &&
        Date.now() - lastInbound.createdAt.getTime() <= CLOUD_API_WINDOW_MS;
      if (!withinWindow) {
        await mark(row.id, "SKIPPED", "window_closed_24h");
        return;
      }
    }

    // Free-form burst (plan 3.2.1, revised): when the campaign carries exactly
    // ONE image, the text rides as that image's caption - one WhatsApp message,
    // one chat bubble, exactly like sending a photo with a caption by hand.
    // With no image (or several), the text is its own message first and each
    // image follows as a separate media message (WhatsApp cannot group several
    // images into one business message). Every media row stores its mediaId so
    // the inbox renders the actual image, never a text placeholder.
    const body = campaign.body.trim();
    const imageIds = campaign.imageIds;
    const burstIds: Array<string | undefined> = [];

    if (imageIds.length === 1) {
      const imageId = imageIds[0];
      const media = await asset(imageId);
      if (!media) {
        throw new Error(`Image asset not found: ${imageId}`);
      }
      const result = await provider.sendImage({
        to: row.phone,
        link: publicMediaUrl(imageId),
        bytes: Buffer.from(media.data),
        mimeType: media.mimeType,
        caption: body.length > 0 ? campaign.body : undefined,
      });
      await recordOutbound({
        tenantId: row.tenantId,
        conversationId: conversation.id,
        body: campaign.body,
        waMessageId: result.waMessageId,
        kind: "MEDIA",
        mediaId: imageId,
      });
      await mark(row.id, "SENT", undefined, result.waMessageId);
      return;
    }

    if (body.length > 0) {
      const result = await provider.sendText({ to: row.phone, body: campaign.body });
      await recordOutbound({
        tenantId: row.tenantId,
        conversationId: conversation.id,
        body: campaign.body,
        waMessageId: result.waMessageId,
      });
      burstIds.push(result.waMessageId);
    }
    for (const imageId of imageIds) {
      const media = await asset(imageId);
      if (!media) {
        throw new Error(`Image asset not found: ${imageId}`);
      }
      const result = await provider.sendImage({
        to: row.phone,
        link: publicMediaUrl(imageId),
        bytes: Buffer.from(media.data),
        mimeType: media.mimeType,
      });
      await recordOutbound({
        tenantId: row.tenantId,
        conversationId: conversation.id,
        body: "",
        waMessageId: result.waMessageId,
        kind: "MEDIA",
        mediaId: imageId,
      });
      burstIds.push(result.waMessageId);
    }
    await mark(row.id, "SENT", undefined, burstIds[0]);
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await mark(row.id, "FAILED", reason);
  }
}

async function mark(
  id: string,
  status: "SENT" | "FAILED" | "SKIPPED",
  reason?: string,
  waMessageId?: string
): Promise<void> {
  await prisma.campaignMessage.update({
    where: { id },
    data: {
      status,
      reason: reason ?? null,
      waMessageId: waMessageId ?? null,
      claimedAt: null,
      ...(status === "SENT" ? { sentAt: new Date() } : {}),
    },
  });
}

// One OUTBOUND Message row per burst item, attributed to the campaign. Like
// scenario sends, these deliberately do NOT count as "answered" for the agent
// drain (decision 2.4): a blast never suppresses the AI replying to a
// customer's pending question. Per-recipient attribution lives on the
// CampaignMessage row, so the Message row itself carries only the content.
async function recordOutbound(args: {
  tenantId: string;
  conversationId: string;
  body: string;
  waMessageId?: string;
  kind?: "TEXT" | "MEDIA";
  mediaId?: string;
}): Promise<void> {
  await prisma.message.create({
    data: {
      tenantId: args.tenantId,
      conversationId: args.conversationId,
      direction: "OUTBOUND",
      senderType: "CAMPAIGN",
      body: args.body,
      waMessageId: args.waMessageId,
      kind: args.kind ?? "TEXT",
      mediaId: args.mediaId,
    },
  });
  await prisma.conversation.update({
    where: { id: args.conversationId },
    data: { lastMessageAt: new Date() },
  });
}

// ─────────────────────────── Close runs ───────────────────────────

async function closeFinishedRuns(): Promise<void> {
  // Runs with zero remaining PENDING or SENDING rows (including
  // zero-recipient fires). A claimed-but-unsent row must never close its run.
  const stale = await withSystemContext(async () =>
    prisma.campaignRun.findMany({
      where: {
        finishedAt: null,
        messages: { none: { status: { in: ["PENDING", "SENDING"] } } },
      },
      take: CLOSE_RUNS_PER_TICK,
    })
  );
  for (const run of stale) {
    await withTenantContext(run.tenantId, async () => {
      const grouped = await prisma.campaignMessage.groupBy({
        by: ["status"],
        where: { runId: run.id },
        _count: { _all: true },
      });
      const counts = {
        total: grouped.reduce((sum, g) => sum + g._count._all, 0),
        sent: grouped.find((g) => g.status === "SENT")?._count._all ?? 0,
        failed: grouped.find((g) => g.status === "FAILED")?._count._all ?? 0,
        skipped: grouped.find((g) => g.status === "SKIPPED")?._count._all ?? 0,
      };
      await prisma.campaignRun.update({
        where: { id: run.id },
        data: { finishedAt: new Date(), counts },
      });
    });
  }
}
