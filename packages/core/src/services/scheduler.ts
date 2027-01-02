import cron from "node-cron";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import {
  systemRaw,
  withSystemContext,
  withTenantContext,
  withTenantTransaction,
} from "@attcos/core/lib/tenant-context";
import { tenantActive } from "@attcos/core/lib/tenant-status";
import { computeCostUsd } from "@attcos/core/lib/llm-usage";
import { startBaileysChannels, startBaileysHeartbeat, fetchContactAvatar } from "@attcos/core/services/baileys";
import {
  registerScenarioEngine,
  resumePausedRuns,
  runScheduledTriggers,
} from "@attcos/core/lib/scenario-engine";
import { sendAgentMessage } from "@attcos/core/lib/agent-outbox";
import { getTemplateBody } from "@attcos/core/lib/message-templates";
import { withSystemLock } from "@attcos/core/lib/system-lock";
import { processCampaigns } from "@attcos/core/lib/campaign-engine";
import { closeDueSnapshots } from "@attcos/core/lib/kpi";
import { parseAutoCloseConfig } from "@attcos/core/lib/auto-close";
import { logAction, toJsonValue } from "@attcos/core/lib/audit";
import { OVERDUE_GRACE_DAYS, overdueCutoff } from "@attcos/core/lib/billing-overdue";

// In-process periodic jobs (PRD 23A - no Redis/queue; node-cron runs inside
// the worker process). Server-only: callers must invoke startScheduler() from
// a server context; it is a no-op on the client.

let started = false;

export function startScheduler(): void {
  if (started) return;
  if (typeof window !== "undefined") return; // never schedule on the client
  started = true;
  // Reconnect any already-CONNECTED Baileys channels (session keys persist in
  // the BaileysAuth table, so no re-scan unless logged out). Fire-and-forget.
  void startBaileysChannels().catch((err: unknown) => {
    console.error("[scheduler] Baileys boot reconnect failed:", err);
  });
  // Auto-reconnect Baileys sockets that get killed by the host proxy so
  // inbound messages don't silently drop.
  startBaileysHeartbeat();
  // Subscribe the scenario engine to the event bus (triggers). Idempotent -
  // safe to call on every health-check ping.
  registerScenarioEngine();
  // Every minute - resume scenario runs paused on a Wait node whose resumeAt
  // has passed, plus runs deferred at the concurrency cap; and evaluate the
  // scheduler-driven triggers (ON_SCHEDULE time match, ON_NO_REPLY silence
  // windows). Bounded per tick; remaining picked up next tick. Fire-and-forget,
  // per-run errors logged inside the engine. D10d: the whole minute tick is
  // one unit under the system lock (TTL 90s: tolerates a slow tick, self-heals
  // a crashed one).
  cron.schedule("* * * * *", () => {
    void withSystemLock("scenario-tick", 90, runScenarioTick)
      .catch((err: unknown) => {
        console.error("[scheduler] scenario tick threw:", err);
      });
    // Campaign engine (feature plan 2026-11-01): fires due campaigns, delivers
    // due per-recipient rows, closes finished runs. Same tick, its own lease -
    // the TTL (300s) sits far above a tick's worst case (≤50 bounded provider
    // calls), so a second instance can never start mid-tick (engine comment).
    void withSystemLock("campaign-tick", 300, processCampaigns)
      .catch((err: unknown) => {
        console.error("[scheduler] campaign tick threw:", err);
      });
  });
  // KPI snapshot close (PRD 17): daily at 00:10 Jakarta (17:10 UTC), plus a
  // boot catch-up so a worker that was down at the boundary still closes the
  // period on restart. closeDueSnapshots is idempotent (backfill walks only
  // missing periodKeys), so extra invocations are harmless. D10d: the lock
  // keeps a second instance from double-writing the same close.
  const kpiTick = (): void => {
    void withSystemLock("kpi-snapshots", 300, closeDueSnapshots)
      .then((r) => {
        if (r) {
          console.log(
            `[scheduler] KPI snapshots: wrote ${r.written} across ${r.tenants} tenant(s)`
          );
        } else {
          console.log("[scheduler] KPI snapshots: skipped (lock held)");
        }
      })
      .catch((err: unknown) => {
        console.error("[scheduler] KPI snapshot tick threw:", err);
      });
  };
  cron.schedule("10 17 * * *", kpiTick);
  kpiTick();
  // PRD 33: daily USD/IDR rate for LLM cost conversion. open.er-api.com is a
  // free, keyless endpoint (verified live 2026-11-27, refreshes ~00:02 UTC);
  // the tick runs at 00:20 UTC plus a boot catch-up. Fail-soft: a failed
  // fetch leaves the latest existing rate in place (recordLlmUsage reuses it).
  const fxTick = (): void => {
    void withSystemLock("fx-rate-tick", 120, refreshFxRate)
      .then(() => undefined)
      .catch((err: unknown) => {
        console.error("[scheduler] FX rate tick threw:", err);
      });
  };
  cron.schedule("20 0 * * *", fxTick);
  fxTick();
  // PRD 33 amendment 2026-11-27: auto-sync model prices every 6 hours plus a
  // boot catch-up, so cost is known without any operator input and calls made
  // before a model's first price are backfilled within one tick.
  const priceTick = (): void => {
    void withSystemLock("llm-price-tick", 120, syncLlmPrices)
      .then(() => undefined)
      .catch((err: unknown) => {
        console.error("[scheduler] LLM price tick threw:", err);
      });
  };
  cron.schedule("40 */6 * * *", priceTick);
  priceTick();
  // PRD 27 avatar backfill: every 6 hours, bounded at 50 contacts per run
  // (WhatsApp rate-limit guard), for avatarless contacts on a Baileys
  // channel. New inbound messages fetch their avatar immediately; this
  // sweep covers the outbound-first backlog. The worker is the only
  // socket owner, so it only produces photos while it runs.
  cron.schedule("20 */6 * * *", () => {
    void withSystemLock("avatar-backfill", 600, backfillContactAvatars)
      .then((n) => {
        if (n && n > 0) console.log(`[scheduler] avatar backfill: stored ${n}`);
      })
      .catch((err: unknown) => {
        console.error("[scheduler] avatar backfill threw:", err);
      });
  });
  // PRD 14 amendment 2026-11-28: overdue downgrade tick. Daily at 01:00 UTC
  // plus a boot catch-up, under the billing-overdue-tick lock. A tenant whose
  // invoice is ISSUED and unpaid more than 7 days past due is downgraded to
  // the Free entitlements (planId stashed in overduePlanId, restored when no
  // invoice is overdue). Fail-soft per tenant.
  const billingTick = (): void => {
    void withSystemLock("billing-overdue-tick", 600, runBillingOverdueTick)
      .then((r) => {
        if (r && (r.downgraded > 0 || r.restored > 0)) {
          console.log(
            `[scheduler] billing overdue: ${r.downgraded} downgraded, ${r.restored} restored`
          );
        }
      })
      .catch((err: unknown) => {
        console.error("[scheduler] billing overdue tick threw:", err);
      });
  };
  cron.schedule("0 1 * * *", billingTick);
  billingTick();
}

const AVATAR_BACKFILL_BATCH = 50;

// PRD 33: daily USD/IDR rate (AUTO). The response shape is the documented
// open.er-api.com v6 payload: { result: "success", rates: { IDR: number } }.
const FX_RATE_URL = "https://open.er-api.com/v6/latest/USD";
const fxRateResponseSchema = z.object({
  result: z.literal("success"),
  rates: z.object({ IDR: z.number() }),
});

function utcDayStart(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

// Exactly one AUTO row per UTC day. `update: {}` is a no-op, so an existing
// row (AUTO or a MANUAL correction) is never overwritten.
async function refreshFxRate(): Promise<void> {
  const day = utcDayStart(new Date());
  const res = await fetch(FX_RATE_URL, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    console.error(
      `[scheduler] FX rate fetch failed: ${res.status} ${res.statusText}`
    );
    return;
  }
  const parsed = fxRateResponseSchema.safeParse(await res.json());
  if (!parsed.success) {
    console.error("[scheduler] FX rate response shape unexpected");
    return;
  }
  await prisma.fxRate.upsert({
    where: { date: day },
    update: {},
    create: {
      date: day,
      usdIdr: new Prisma.Decimal(String(parsed.data.rates.IDR)).toDecimalPlaces(2),
      source: "AUTO",
    },
  });
  console.log(
    `[scheduler] FX rate ${day.toISOString().slice(0, 10)}: 1 USD = ${parsed.data.rates.IDR} IDR`
  );
}

// PRD 33 amendment 2026-11-27 (owner direction): model prices are
// AUTO-SYNCED, never hand-entered. Source is the community-maintained LiteLLM
// catalog (USD per token for ~7k models), fetched daily and matched against
// the models this installation actually uses (usage rows + LLM env vars).
// Fail-soft: a failed fetch keeps the existing price rows.
const LLM_PRICE_CATALOG_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const catalogEntrySchema = z
  .object({
    input_cost_per_token: z.number().optional(),
    output_cost_per_token: z.number().optional(),
  })
  .passthrough();
const catalogSchema = z.record(z.string(), catalogEntrySchema);

type CatalogEntry = z.infer<typeof catalogEntrySchema>;

// Exact key first; otherwise the shortest provider-prefixed key that ends
// with "/<model>" (LiteLLM lists e.g. "gemini/gemini-2.5-flash" next to the
// plain key, plus azure/vertex variants with the same price).
function matchCatalogEntry(
  catalog: Record<string, CatalogEntry>,
  model: string
): CatalogEntry | null {
  if (catalog[model]) return catalog[model];
  const lower = model.toLowerCase();
  const candidates = Object.keys(catalog)
    .filter((k) => k.toLowerCase().endsWith(`/${lower}`))
    .sort((a, b) => a.split("/").length - b.split("/").length);
  return candidates.length > 0 ? catalog[candidates[0]] : null;
}

async function syncLlmPrices(): Promise<void> {
  const res = await fetch(LLM_PRICE_CATALOG_URL, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    console.error(
      `[scheduler] LLM price catalog fetch failed: ${res.status} ${res.statusText}`
    );
    return;
  }
  const parsed = catalogSchema.safeParse(await res.json());
  if (!parsed.success) {
    console.error("[scheduler] LLM price catalog shape unexpected");
    return;
  }
  const catalog = parsed.data;

  const used = new Set<string>();
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const rows = await withSystemContext(() =>
    prisma.llmUsage.findMany({
      where: { createdAt: { gte: since } },
      select: { model: true },
      distinct: ["model"],
    })
  );
  for (const r of rows) used.add(r.model);
  for (const m of [
    process.env.LLM_CHAT_MODEL,
    process.env.LLM_SCENARIO_MODEL,
    process.env.LLM_EMBEDDING_MODEL,
  ]) {
    if (m) used.add(m);
  }
  used.add("gemini-decision-1");

  let synced = 0;
  for (const model of used) {
    const entry = matchCatalogEntry(catalog, model);
    if (!entry) continue;
    if (
      entry.input_cost_per_token === undefined &&
      entry.output_cost_per_token === undefined
    ) {
      continue;
    }
    const inputUsdPer1M = new Prisma.Decimal(
      String(entry.input_cost_per_token ?? 0)
    ).mul(1_000_000);
    const outputUsdPer1M = new Prisma.Decimal(
      String(entry.output_cost_per_token ?? 0)
    ).mul(1_000_000);
    await prisma.llmModelPrice.upsert({
      where: { model },
      create: {
        model,
        inputUsdPer1M,
        outputUsdPer1M,
        updatedById: "system",
      },
      update: { inputUsdPer1M, outputUsdPer1M, updatedById: "system" },
    });
    // Fill cost on rows recorded before this model had a price. Those rows
    // were UNKNOWN, not priced differently, so filling them is not a history
    // rewrite; each row keeps its own FX snapshot (costIdr stays null when
    // the row has none). Bounded per run - the next tick continues.
    const unpriced = await withSystemContext(() =>
      prisma.llmUsage.findMany({
        where: { model, costUsd: null },
        select: {
          id: true,
          promptTokens: true,
          completionTokens: true,
          fxRateIdrPerUsd: true,
        },
        take: 1000,
      })
    );
    for (const u of unpriced) {
      const costUsd = computeCostUsd({
        promptTokens: u.promptTokens ?? undefined,
        completionTokens: u.completionTokens ?? undefined,
        inputUsdPer1M,
        outputUsdPer1M,
      });
      await withSystemContext(() =>
        prisma.llmUsage.update({
          where: { id: u.id },
          data: {
            costUsd,
            costIdr: u.fxRateIdrPerUsd
              ? costUsd.mul(u.fxRateIdrPerUsd).toDecimalPlaces(4)
              : null,
          },
        })
      );
    }
    synced += 1;
  }
  console.log(`[scheduler] LLM prices synced for ${synced} model(s)`);
}

async function backfillContactAvatars(): Promise<number> {
  // Avatarless contacts whose latest conversation is on a connected
  // Baileys channel. Uses the conversation's channelId: the socket that
  // must fetch the photo belongs to that channel.
  const rows = await withSystemContext(async () =>
    prisma.contact.findMany({
      where: {
        avatarMediaId: null,
        conversations: {
          some: {
            channel: { provider: "BAILEYS", status: "CONNECTED" },
          },
        },
      },
      select: {
        id: true,
        tenantId: true,
        phone: true,
        conversations: {
          orderBy: { lastMessageAt: "desc" },
          take: 1,
          select: { channelId: true },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: AVATAR_BACKFILL_BATCH,
    })
  );
  let stored = 0;
  for (const row of rows) {
    const channelId = row.conversations[0]?.channelId;
    if (!channelId) continue;
    // Audit run-2 functional bug: these probes ran OUTSIDE any ALS context,
    // so under the fail-closed RLS policy they returned zero rows and the
    // whole sweep was a silent no-op. They now run inside the tenant context.
    // (fetchContactAvatar itself re-checks avatarMediaId, but the "after"
    // probe is what counts the stored result.)
    const result = await withTenantContext(row.tenantId, async () => {
      const before = await prisma.contact.findUnique({
        where: { id: row.id },
        select: { avatarMediaId: true },
      });
      if (!before || before.avatarMediaId) return false;
      await fetchContactAvatar({
        channelId,
        tenantId: row.tenantId,
        phone: row.phone,
      });
      const after = await prisma.contact.findUnique({
        where: { id: row.id },
        select: { avatarMediaId: true },
      });
      return !!after?.avatarMediaId;
    });
    if (result) stored += 1;
  }
  return stored;
}

// PRD 14 amendment 2026-11-28: downgrade tenants whose ISSUED invoices are
// more than 7 days past due, restore the stashed plan (Tenant.overduePlanId)
// once no invoice is overdue. Fail-soft per tenant: one bad tenant never
// blocks the rest, and the lock (billing-overdue-tick) serializes instances.
// Exported for the billing self-check: the tick must be runnable against a
// test invoice without booting the whole worker.
export async function runBillingOverdueTick(): Promise<{
  downgraded: number;
  restored: number;
}> {
  // Owner request 2026-12-14: the grace window comes from the admin
  // Financial page (BillingSetting.graceDays) instead of the old hardcoded
  // 7 days. Missing setting keeps the documented default.
  const settings = await withSystemContext(async () =>
    prisma.billingSetting.findUnique({ where: { id: "singleton" } })
  );
  const graceDays = settings?.graceDays ?? OVERDUE_GRACE_DAYS;
  const cutoff = overdueCutoff(new Date(), graceDays);

  const overdue = await withSystemContext(async () =>
    prisma.tenant.findMany({
      where: {
        planId: { not: null },
        overduePlanId: null,
        invoices: { some: { status: "ISSUED", dueAt: { lt: cutoff } } },
      },
      select: { id: true, planId: true },
    })
  );
  let downgraded = 0;
  for (const tenant of overdue) {
    const planId = tenant.planId;
    if (!planId) continue;
    try {
      const changed = await withTenantContext(tenant.id, async () => {
        const invoices = await prisma.invoice.findMany({
          where: { tenantId: tenant.id, status: "ISSUED", dueAt: { lt: cutoff } },
          select: { id: true },
        });
        const res = await prisma.tenant.updateMany({
          where: { id: tenant.id, planId, overduePlanId: null },
          data: { overduePlanId: planId, planId: null },
        });
        if (res.count !== 1) return false;
        await logAction({
          tenantId: tenant.id,
          agentId: null,
          action: "billing.overdue_downgrade",
          entityType: "Tenant",
          entityId: tenant.id,
          approvalStatus: "NONE",
          afterValue: toJsonValue({
            fromPlanId: planId,
            invoiceIds: invoices.map((i) => i.id),
          }),
        });
        return true;
      });
      if (changed) downgraded += 1;
    } catch (err: unknown) {
      console.error(
        `[scheduler] overdue downgrade failed for tenant ${tenant.id}:`,
        err
      );
    }
  }

  const restorable = await withSystemContext(async () =>
    prisma.tenant.findMany({
      where: {
        overduePlanId: { not: null },
        invoices: { none: { status: "ISSUED", dueAt: { lt: cutoff } } },
      },
      select: { id: true, overduePlanId: true },
    })
  );
  let restored = 0;
  for (const tenant of restorable) {
    const planId = tenant.overduePlanId;
    if (!planId) continue;
    try {
      const planExists = await withSystemContext(async () =>
        prisma.plan.findUnique({ where: { id: planId }, select: { id: true } })
      );
      const changed = await withTenantContext(tenant.id, async () => {
        if (!planExists) {
          // The stashed plan was deleted. Clear the dangling pointer so the
          // tenant can be assigned a valid plan instead of retrying FK errors.
          await prisma.tenant.updateMany({
            where: { id: tenant.id, overduePlanId: planId, planId: null },
            data: { overduePlanId: null },
          });
          await logAction({
            tenantId: tenant.id,
            agentId: null,
            action: "billing.overdue_restore_missing_plan",
            entityType: "Tenant",
            entityId: tenant.id,
            approvalStatus: "NONE",
            afterValue: toJsonValue({ missingPlanId: planId }),
          });
          return false;
        }
        const res = await prisma.tenant.updateMany({
          where: { id: tenant.id, overduePlanId: planId, planId: null },
          data: { planId, overduePlanId: null },
        });
        if (res.count !== 1) {
          // A plan was assigned manually during the downgrade: keep it, just
          // clear the stash so the tick stops considering this tenant.
          await prisma.tenant
            .updateMany({
              where: { id: tenant.id, overduePlanId: planId },
              data: { overduePlanId: null },
            })
            .catch(() => undefined);
          return false;
        }
        await logAction({
          tenantId: tenant.id,
          agentId: null,
          action: "billing.overdue_restored",
          entityType: "Tenant",
          entityId: tenant.id,
          approvalStatus: "NONE",
          afterValue: toJsonValue({ toPlanId: planId }),
        });
        return true;
      });
      if (changed) restored += 1;
    } catch (err: unknown) {
      console.error(
        `[scheduler] overdue restore failed for tenant ${tenant.id}:`,
        err
      );
    }
  }

  return { downgraded, restored };
}

// The once-a-minute scenario work, extracted so the system lock can wrap the
// whole tick as one unit.
async function runScenarioTick(): Promise<void> {
  await resumePausedRuns().catch((err: unknown) => {
    // Per-run errors are logged inside; swallow top-level failures.
    console.error("[scheduler] resumePausedRuns threw:", err);
  });
  await runScheduledTriggers().catch((err: unknown) => {
    console.error("[scheduler] runScheduledTriggers threw:", err);
  });
  await closeIdleSessions().catch((err: unknown) => {
    console.error("[scheduler] closeIdleSessions threw:", err);
  });
}

// Session-close: send the tenant's `session_end` template to conversations
// whose last message is the agent's reply and whose customer has been
// silent for the tenant's configured auto-close window. Free-form WhatsApp
// is allowed only inside Meta's 24h customer-service window (counted from
// the last INBOUND message); older threads are closed silently without a
// send. Sends are paced (per-tick cap + gap) so enabling the feature or
// draining a backlog never fans out as a burst. One message per
// conversation per window (tracked in Conversation.settings), skipped for
// RESOLVED or human-owned conversations, and only for tenants that enabled
// the auto-close setting (see the block below for the trigger semantics).
const conversationSettingsSchema = z.record(z.unknown());

// Auto session close (owner decision 2026-11-11, PRD 03 amendment): the
// trigger is the REVERSED one - close when the agent's reply is the last
// message and the customer has been silent for the tenant's configured
// window. An unanswered CUSTOMER message never auto-closes. Per-tenant
// setting in Tenant.settings.autoClose (default disabled); the status also
// flips to RESOLVED and the next inbound reopens the conversation.
const AUTO_CLOSE_MIN_IDLE_MINUTES = 15; // the schema's lower bound
const AUTO_CLOSE_SLACK_MS = 5 * 60 * 1000; // missed-tick tolerance
// Send pacing. The first sweep after a tenant enables this setting faces the
// whole backlog, and sending identical end-of-chat messages back to back is
// exactly the pattern WhatsApp flags as broadcast spam. Cap messages per
// tick and space them out; the remainder is picked up on the next minutes.
const AUTO_CLOSE_MAX_SENDS_PER_TICK = 5;
const AUTO_CLOSE_SEND_GAP_MS = 4000;
// Free-form text is only allowed inside Meta's 24h customer-service window,
// counted from the last INBOUND (customer) message. Outside it there is no
// legitimate way to deliver the close message: close silently instead of
// firing at stale threads.
const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

async function closeIdleSessions(): Promise<void> {
  // Coarse pre-filter at the MINIMUM configurable idle (+ slack); the exact
  // per-tenant window is checked below. The JSON path filter means only
  // tenants that enabled the feature are even scanned.
  const minCutoff = new Date(
    Date.now() - (AUTO_CLOSE_MIN_IDLE_MINUTES * 60 * 1000 + AUTO_CLOSE_SLACK_MS)
  );

  const candidateRows = await systemRaw(
    prisma.$queryRaw<Array<{ id: string }>>`
      SELECT c.id
      FROM "Conversation" c
      JOIN LATERAL (
        SELECT m.direction
        FROM "Message" m
        WHERE m."tenantId" = c."tenantId"
          AND m."conversationId" = c.id
        ORDER BY m."createdAt" DESC
        LIMIT 1
      ) last_msg ON true
      JOIN "Tenant" t ON t.id = c."tenantId"
      WHERE c.status = 'OPEN'
        AND c."assigneeUserId" IS NULL
        AND c."lastMessageAt" < ${minCutoff}
        AND t.status = 'ACTIVE'
        AND (t.settings #>> '{autoClose,enabled}') = 'true'
        AND last_msg.direction = 'OUTBOUND'
      ORDER BY c."lastMessageAt" ASC
      LIMIT 20
    `
  );
  const conversations = await withSystemContext(async () => {
    if (candidateRows.length === 0) return [];
    const rows = await prisma.conversation.findMany({
      where: { id: { in: candidateRows.map((r) => r.id) } },
      include: {
        channel: true,
        tenant: { select: { settings: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return candidateRows
      .map((r) => byId.get(r.id))
      .filter((r): r is (typeof rows)[number] => r !== undefined);
  });

  let sends = 0;
  for (const conversation of conversations) {
    if (sends >= AUTO_CLOSE_MAX_SENDS_PER_TICK) break;
    try {
      // RLS context + suspension guard (PRD 16 SEC-1/SEC-4).
      await withTenantContext(conversation.tenantId, async () => {
        const cfg = parseAutoCloseConfig(conversation.tenant.settings);
        if (!cfg.enabled) return;
        const cutoff = new Date(
          Date.now() - (cfg.idleMinutes * 60 * 1000 + AUTO_CLOSE_SLACK_MS)
        );

        // The agent must have the last word: close ONLY when the last
        // message is the agent's reply and the customer never answered it.
        // An unanswered customer message is a gap for staff, not a closure
        // (owner decision 2026-11-11).
        const last = await prisma.message.findFirst({
          where: { conversationId: conversation.id },
          orderBy: { createdAt: "desc" },
        });
        if (!last || last.direction !== "OUTBOUND") return;
        if (last.createdAt > cutoff) return;

        // Already closed for this window?
        const rawSettings = conversationSettingsSchema.safeParse(
          conversation.settings ?? {}
        );
        const settings = rawSettings.success ? rawSettings.data : {};
        if (settings.lastAutoClosedMessageId === last.id) return;

        const markResolved = () =>
          withTenantTransaction(conversation.tenantId, async (tx) => {
            const fresh = await tx.conversation.findFirst({
              where: {
                id: conversation.id,
                tenantId: conversation.tenantId,
                status: "OPEN",
              },
              select: { id: true, settings: true, lastMessageAt: true },
            });
            if (!fresh) return false;
            const latest = await tx.message.findFirst({
              where: { tenantId: conversation.tenantId, conversationId: conversation.id },
              orderBy: { createdAt: "desc" },
              select: { id: true, direction: true, createdAt: true },
            });
            if (
              !latest ||
              latest.id !== last.id ||
              latest.direction !== "OUTBOUND" ||
              latest.createdAt > cutoff
            ) {
              return false;
            }
            const freshSettingsRaw = conversationSettingsSchema.safeParse(
              fresh.settings ?? {}
            );
            const freshSettings = freshSettingsRaw.success ? freshSettingsRaw.data : {};
            const updated = await tx.conversation.updateMany({
              where: {
                id: conversation.id,
                tenantId: conversation.tenantId,
                status: "OPEN",
                lastMessageAt: fresh.lastMessageAt,
              },
              data: {
                // "Closed the chat" means the status too: leaves the inbox's
                // active filter. The next inbound flips it back to OPEN
                // (inbox.ts findOrCreateConversation).
                status: "RESOLVED",
                settings: {
                  ...freshSettings,
                  sessionClosedAt: new Date().toISOString(),
                  solvedAt: new Date().toISOString(),
                  lastAutoClosedMessageId: last.id,
                },
              },
            });
            return updated.count === 1;
          });

        // Outside Meta's 24h customer-service window (no inbound, or the
        // last customer message is older than 24h) a free-form close message
        // cannot be delivered. Close silently: no message goes out at all.
        const lastInbound = await prisma.message.findFirst({
          where: { conversationId: conversation.id, direction: "INBOUND" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });
        if (
          !lastInbound ||
          Date.now() - lastInbound.createdAt.getTime() > CUSTOMER_SERVICE_WINDOW_MS
        ) {
          await markResolved();
          return;
        }

        if (conversation.channel.status !== "CONNECTED") return;
        if (sends >= AUTO_CLOSE_MAX_SENDS_PER_TICK) return;

        const body = await getTemplateBody(
          conversation.tenantId,
          "session_end",
          "Terima kasih sudah mengobrol dengan kami! Jika ada pertanyaan lain, silakan chat kembali ya. 😊"
        );
        if (!body) return;

        if (sends > 0) {
          await new Promise((r) => setTimeout(r, AUTO_CLOSE_SEND_GAP_MS));
        }
        // L6: persist the close marker BEFORE the send. A crash between the
        // two then costs one undelivered goodbye instead of a duplicate close
        // message on the next tick (the marker is what suppresses a re-close;
        // a send failure still leaves the conversation resolved for staff).
        const closed = await markResolved();
        if (!closed) return;
        await sendAgentMessage({
          channel: conversation.channel,
          conversationId: conversation.id,
          customerPhone: conversation.customerPhone,
          body,
          agentId: null,
          action: "conversation.session_closed",
        });
        sends += 1;
      });
    } catch (err) {
      console.error(
        `[scheduler] session-close failed for conversation ${conversation.id}: ${err instanceof Error ? err.message : err}`
      );
    }
  }
}

