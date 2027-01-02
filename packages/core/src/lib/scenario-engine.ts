import { Prisma } from "@prisma/client";
import type { ScenarioRunStatus } from "@prisma/client";
import prisma from "@attcos/core/lib/db";
import {
  tenantRaw,
  withSystemContext,
  withTenantContext,
} from "@attcos/core/lib/tenant-context";
import { tenantActive } from "@attcos/core/lib/tenant-status";
import { getProvider } from "@attcos/core/lib/whatsapp-provider";
import { logAction, toJsonValue } from "@attcos/core/lib/audit";
import { CLOUD_API_WINDOW_MS, assignConversation, findOrCreateConversation } from "@attcos/core/lib/inbox";
import { setConversationStage } from "@attcos/core/lib/pipeline";
import { generateText, isTextLlmConfigured } from "@attcos/core/services/llm";
import { sendEmailWithProvider } from "@attcos/core/services/email";
import { resolveEmailProvider } from "@attcos/core/lib/email-config";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { chargeCredits, getCreditStatus } from "@attcos/core/lib/credits";
import { events } from "@attcos/core/lib/events";
import type {
  ConversationNewEvent,
  OrderPurchasedEvent,
  ConversationTaggedEvent,
  ConversationHandoffEvent,
  ConversationInboundEvent,
} from "@attcos/core/lib/events";
import {
  formatMenuBody,
  hasWaitingMenuRun,
  isMenuSelectionMessage,
  matchMenuOption,
  solvedAtFromSettings,
} from "@attcos/core/lib/scenario-interactive";
import {
  scenarioGraphSchema,
  runContextSchema,
  triggerConfigSchema,
  type ScenarioGraph,
  type ScenarioNode,
  type RunContext,
  type ScenarioTriggerType,
  type TriggerConfig,
} from "@attcos/core/types/scenario";

// Scenario execution engine. Fire-and-forget: a scenario injects outbound
// messages at trigger times and never owns the conversation - the AI agent
// handles any customer reply as normal. Runs are persisted state machines so a
// process restart/deploy never loses a paused (Wait) run; node-cron resumes
// due runs. Channel-agnostic; on Cloud API no send lands past the 24h
// customer-service window (skipped + audited at runtime).
//
// Concurrency is bounded: at most MAX_CONCURRENT advances run at once; overflow
// is deferred (set WAITING with resumeAt=now) and picked up by the cron tick -
// never silently dropped.

const MAX_CONCURRENT_ADVANCES = 16;
const MAX_NODES_PER_ADVANCE = 200; // defense vs. a malformed cyclic graph
// A RUNNING row with no update for this long is treated as orphaned by a
// crashed worker: fail it and release its dedup key so the trigger can retry.
const STALE_RUNNING_MS = 15 * 60 * 1000;
// A Menu node waiting for a customer choice is held as WAITING with
// resumeAt=null. After this long with no matching reply, fail the run so it
// cannot sit open forever.
const CHOICE_WAIT_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;

let activeAdvances = 0;

// ─────────────────────────── Registration ───────────────────────────
// Subscribe the engine to the event bus. Called once from startScheduler()
// (server-only, after the Baileys/Sheets jobs). Idempotent.
let registered = false;
export function registerScenarioEngine(): void {
  if (registered) return;
  if (typeof window !== "undefined") return;
  registered = true;

  events.conversationNew.on((e: ConversationNewEvent) => {
    void startRunsForTrigger("ON_NEW_CONVERSATION", e.tenantId, {
      dedupKey: e.conversationId,
      conversationId: e.conversationId,
      context: {
        customer_name: e.customerName ?? "",
        customer_phone: e.customerPhone,
        conversation_id: e.conversationId,
      },
    }).catch((err: unknown) => console.error("[scenario] conversation.new trigger threw:", err));
  });

  events.orderPurchased.on((e: OrderPurchasedEvent) => {
    void startRunsForTrigger("ON_PURCHASE", e.tenantId, {
      dedupKey: e.orderId,
      conversationId: e.conversationId,
      customerPhone: e.customerPhone,
      context: {
        customer_name: e.customerName ?? "",
        order_id: e.orderId,
        order_total: e.orderTotal,
        order_items: e.orderItems
          .map((it) => `${it.quantity}x ${it.productName}`)
          .join(", "),
      },
    }).catch((err: unknown) => console.error("[scenario] order.purchased trigger threw:", err));
  });

  events.conversationTagged.on((e: ConversationTaggedEvent) => {
    void startRunsForTrigger("ON_TAG_ADDED", e.tenantId, {
      dedupKey: `${e.conversationId}:${e.tagId}`,
      conversationId: e.conversationId,
      context: {
        customer_phone: "",
        conversation_id: e.conversationId,
        tag_name: e.tagName,
      },
    }).catch((err: unknown) => console.error("[scenario] conversation.tagged trigger threw:", err));
  });

  events.conversationHandoff.on((e: ConversationHandoffEvent) => {
    // dedupKey includes the assignee: the same handoff can never double-fire,
    // but a later transfer to a DIFFERENT human can re-run the scenario.
    void startRunsForTrigger("ON_HANDOFF", e.tenantId, {
      dedupKey: `${e.conversationId}:${e.assigneeUserId}`,
      conversationId: e.conversationId,
      context: {
        customer_name: e.customerName ?? "",
        customer_phone: e.customerPhone ?? "",
        conversation_id: e.conversationId,
        assignee_user_id: e.assigneeUserId,
      },
    }).catch((err: unknown) => console.error("[scenario] conversation.handoff trigger threw:", err));
  });

  events.conversationInbound.on((e: ConversationInboundEvent) => {
    void resumeWaitingMenuRun(e).catch((err: unknown) =>
      console.error("[scenario] conversation.inbound menu resume threw:", err)
    );
    void startMessageTrigger(e).catch((err: unknown) =>
      console.error("[scenario] conversation.inbound message trigger threw:", err)
    );
  });
}

// ON_MESSAGE fires for each normal customer text message (including existing
// conversations). Interactive replies are consumed by Menu resume, and text
// replies matching a waiting Menu are skipped so a menu scenario cannot loop.
async function startMessageTrigger(e: ConversationInboundEvent): Promise<void> {
  if (e.kind !== "text" || e.interactive) return;
  if (await hasWaitingMenuRun(e.tenantId, e.conversationId)) return;
  if (await isMenuSelectionMessage(e.tenantId, e.conversationId, e.messageId)) return;
  const assigned = await withTenantContext(e.tenantId, async () => {
    const conv = await prisma.conversation.findFirst({
      where: { id: e.conversationId, tenantId: e.tenantId },
      select: { assigneeUserId: true },
    });
    return !!conv?.assigneeUserId;
  });
  if (assigned) return;
  await startRunsForTrigger("ON_MESSAGE", e.tenantId, {
    dedupKey: e.messageId,
    conversationId: e.conversationId,
    customerPhone: e.customerPhone,
    context: {
      customer_name: e.customerName ?? "",
      customer_phone: e.customerPhone,
      conversation_id: e.conversationId,
      message_id: e.messageId,
      message_body: e.body,
    },
  });
}

// ─────────────────────────── Trigger → runs ───────────────────────────

type TriggerInput = {
  dedupKey: string;
  conversationId?: string;
  customerPhone?: string;
  context: RunContext;
};

async function startRunsForTrigger(
  triggerType: ScenarioTriggerType,
  tenantId: string,
  input: TriggerInput
): Promise<void> {
  // SEC-4 (PRD 16): no scenario starts for a suspended tenant. The trigger
  // simply does not fire; the events that would re-fire it do so again after
  // activation.
  if (!(await tenantActive(tenantId))) return;

  // Owner request 2026-12-14 (plan enforcement audit): the feature and credit
  // gates run BEFORE run rows are created, not only at advance time. Without
  // this, a downgraded or creditless tenant accrued doomed RUNNING -> FAILED
  // runs and consumed each trigger's dedupKey - the trigger was swallowed
  // for nothing. Fail-open on the credit read, as everywhere else.
  const entitlements = await getTenantEntitlements(tenantId);
  if (!entitlements.features.includes("scenarios")) return;
  try {
    const credits = await getCreditStatus(tenantId);
    if (credits.exhausted) return;
  } catch (err) {
    console.error(`[scenario] credit check failed for tenant ${tenantId}:`, err);
  }

  // RLS context (PRD 16 SEC-1): scenario/run reads and writes below are this
  // tenant's. Event-bus callers inherit it anyway; entering it here keeps
  // the function safe in every caller.
  await withTenantContext(tenantId, async () => {
    const scenarios = await prisma.scenario.findMany({
      where: { tenantId, triggerType, status: "ACTIVE" },
    });
    if (scenarios.length === 0) return;

  for (const scenario of scenarios) {
    // ON_TAG_ADDED: filter by triggerConfig.tagName if set.
    if (triggerType === "ON_TAG_ADDED") {
      const cfgParsed = parseTriggerConfig(scenario.triggerConfig);
      if (cfgParsed?.tagName && cfgParsed.tagName !== input.context["tag_name"]) {
        continue;
      }
    }

    // Resolve a conversation to bind the run to. ON_PURCHASE may arrive without
    // a conversationId (order created outside a thread) - fall back to the most
    // recent conversation for this customer on a connected channel. If none,
    // the scenario can't deliver anything; skip + audit.
    let conversationId = input.conversationId;
    if (!conversationId && input.customerPhone) {
      conversationId = await resolveConversationByPhone(tenantId, input.customerPhone);
    }
    if (!conversationId) {
      await logAction({
        tenantId,
        agentId: null,
        action: "scenario.trigger_no_conversation",
        entityType: "Scenario",
        entityId: scenario.id,
        approvalStatus: "NONE",
        afterValue: { triggerType, dedupKey: input.dedupKey },
      });
      continue;
    }

    const conv = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId },
      select: { channelId: true, status: true, settings: true },
    });
    if (!conv) continue;
    if (scenario.channelId && conv.channelId !== scenario.channelId) continue;

    if (triggerType === "ON_MESSAGE") {
      const cfg = parseTriggerConfig(scenario.triggerConfig);
      const rearmMinutes = cfg?.rearmAfterMinutes ?? 24 * 60;
      const lastRun = await prisma.scenarioRun.findFirst({
        where: { scenarioId: scenario.id, conversationId },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      if (lastRun) {
        const solvedAt = solvedAtFromSettings(conv.settings);
        const solvedAfterLastRun =
          !!solvedAt && solvedAt.getTime() > lastRun.createdAt.getTime();
        const withinWindow =
          Date.now() - lastRun.createdAt.getTime() < rearmMinutes * 60 * 1000;
        if (
          withinWindow &&
          !solvedAfterLastRun &&
          conv.status !== "RESOLVED"
        ) {
          continue;
        }
      }
    }

    // Idempotent create: @@unique([scenarioId, dedupKey]) means a redelivered
    // event or double-fire collides and we skip the duplicate run.
    const runId = await createRunOnce(scenario, conversationId, input.dedupKey, input.context);
    if (runId) {
      void scheduleAdvance(runId).catch((err: unknown) =>
        console.error(`[scenario] scheduleAdvance ${runId} threw:`, err)
      );
    }
    }
  });
}

// Create one run, idempotently: @@unique([scenarioId, dedupKey]) means a
// redelivered event or double-fire collides (P2002) and returns null instead of
// duplicating the run. Shared by the event triggers and the scheduler-driven
// triggers (ON_SCHEDULE / ON_NO_REPLY).
async function createRunOnce(
  scenario: { id: string; tenantId: string },
  conversationId: string,
  dedupKey: string,
  context: RunContext
): Promise<string | null> {
  try {
    const run = await prisma.scenarioRun.create({
      data: {
        tenantId: scenario.tenantId,
        scenarioId: scenario.id,
        conversationId,
        status: "RUNNING",
        currentNodeId: null,
        context: toJsonValue(context),
        dedupKey,
      },
    });
    return run.id;
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return null; // duplicate trigger - already ran/running for this ref
    }
    console.error(`[scenario] failed to create run for scenario ${scenario.id}:`, err);
    return null;
  }
}

// Find the most recent conversation for a customer on a CONNECTED channel.
// Tenant-scoped; never crosses tenants.
async function resolveConversationByPhone(
  tenantId: string,
  customerPhone: string
): Promise<string | undefined> {
  const conv = await prisma.conversation.findFirst({
    where: { tenantId, customerPhone, channel: { status: "CONNECTED" } },
    orderBy: { lastMessageAt: "desc" },
    include: { channel: true },
  });
  return conv?.id;
}

// ─────────────────────────── Advance ───────────────────────────

async function scheduleAdvance(runId: string): Promise<void> {
  if (activeAdvances >= MAX_CONCURRENT_ADVANCES) {
    // Defer: the cron tick (resumePausedRuns) will pick this up on its next
    // beat. resumeAt=now makes it immediately eligible.
    await prisma.scenarioRun
      .update({ where: { id: runId }, data: { status: "WAITING", resumeAt: new Date() } })
      .catch(() => undefined);
    return;
  }
  activeAdvances++;
  try {
    await advanceRun(runId);
  } finally {
    activeAdvances--;
  }
}

type Transition =
  | { kind: "continue"; nextNodeId: string; result?: Prisma.InputJsonValue }
  | { kind: "wait"; nextNodeId: string; durationMs: number; result?: Prisma.InputJsonValue }
  | { kind: "waitChoice"; nodeId: string; result?: Prisma.InputJsonValue }
  | { kind: "end"; result?: Prisma.InputJsonValue };

async function advanceRun(runId: string): Promise<void> {
  // RLS context (PRD 16 SEC-1): the run lookup crosses tenants, the run's
  // work does not. Split so the load runs in the bypass context and the
  // execution runs in the run's tenant.
  const run = await withSystemContext(async () =>
    prisma.scenarioRun.findUnique({
      where: { id: runId },
      include: { scenario: true },
    })
  );
  if (!run || !run.scenario) return;
  await withTenantContext(run.tenantId, () => advanceRunInner(run));
}

type ScenarioRunWithScenario = Prisma.ScenarioRunGetPayload<{
  include: { scenario: true };
}>;

async function advanceRunInner(run: ScenarioRunWithScenario): Promise<void> {
  if (run.status === "COMPLETED" || run.status === "FAILED") return;

  // M12: atomic claim. A resumed WAITING row can be seen by two ticks at
  // once; only one flips it to RUNNING, the loser skips. Fresh runs are
  // created RUNNING and pass through unclaimed.
  if (run.status === "WAITING") {
    const claimed = await prisma.scenarioRun.updateMany({
      where: { id: run.id, status: "WAITING" },
      data: { status: "RUNNING", resumeAt: null },
    });
    if (claimed.count !== 1) return;
  }

  // SEC-4 (PRD 16): a suspended tenant's runs stay WAITING and retry after
  // activation - the same pause machinery Wait nodes use.
  if (!(await tenantActive(run.tenantId))) {
    await prisma.scenarioRun
      .update({
        where: { id: run.id },
        data: { status: "WAITING", resumeAt: new Date() },
      })
      .catch(() => undefined);
    return;
  }

  // Plan gate (PRD 13): a tenant without the scenarios feature must not keep
  // executing (and burning credits for) runs that were created earlier.
  const entitlements = await getTenantEntitlements(run.tenantId);
  if (!entitlements.features.includes("scenarios")) {
    await failRun(run.id, run.tenantId, "Skenario tidak aktif di paket tenant.");
    return;
  }

  // PRD 14 amendment 2026-11-28: credits exhausted stop scenario runs too -
  // the same hard stop agent replies use, checked BEFORE any node executes or
  // is charged. Scheduled scenarios fire fresh runs on their next trigger
  // after credits reset. A failed check fails open (agent-loop pattern): a
  // billing read must not strand the run, and only WAITING runs are resumed
  // by the tick.
  let credits: Awaited<ReturnType<typeof getCreditStatus>> | null = null;
  try {
    credits = await getCreditStatus(run.tenantId);
  } catch (err) {
    console.error(`[scenario] credit check failed for tenant ${run.tenantId}:`, err);
  }
  if (credits?.exhausted) {
    await failRun(run.id, run.tenantId, "Kredit AI bulan ini habis di paket tenant.");
    return;
  }

  // Owner request 2026-12-14 (plan enforcement audit): one advance can run up
  // to 200 nodes. Re-reading the ledger per node would be one query per node,
  // so the balance is tracked locally and decremented per successful charge -
  // a tenant at N-1 credits can no longer burn the rest of the graph.
  let creditsRemaining =
    credits && credits.limit !== null
      ? Math.max(0, credits.limit - credits.used)
      : Number.POSITIVE_INFINITY;

  const graphParsed = scenarioGraphSchema.safeParse(run.scenario.graph);
  if (!graphParsed.success) {
    await failRun(run.id, run.tenantId, "Graph tidak valid saat runtime.");
    return;
  }
  const graph = graphParsed.data;
  const byId = new Map<string, ScenarioNode>(graph.nodes.map((n) => [n.id, n]));
  const contextParsed = runContextSchema.safeParse(run.context);
  const context: RunContext = contextParsed.success ? contextParsed.data : {};

  // Fresh run: start at the trigger node.
  let currentNodeId = run.currentNodeId;
  if (!currentNodeId) {
    const trigger = graph.nodes.find((n) => n.type === "trigger");
    if (!trigger) {
      await failRun(run.id, run.tenantId, "Tidak ada node trigger.");
      return;
    }
    currentNodeId = trigger.id;
  }

  // Re-entering a resumed WAITING run: currentNodeId already points at the
  // node AFTER the wait (the claim above cleared resumeAt).

  let iterations = 0;
  while (currentNodeId && iterations < MAX_NODES_PER_ADVANCE) {
    iterations++;
    const node = byId.get(currentNodeId);
    if (!node) {
      await failRun(run.id, run.tenantId, `Node tidak ditemukan: ${currentNodeId}.`);
      return;
    }

    let step: { id: string };
    try {
      step = await prisma.scenarioRunStep.create({
        data: {
          tenantId: run.tenantId,
          runId: run.id,
          nodeId: node.id,
          nodeType: node.type,
          status: "RUNNING",
          startedAt: new Date(),
        },
        select: { id: true },
      });
    } catch (err) {
      console.error(`[scenario] step create failed for run ${run.id}:`, err);
      await failRun(
        run.id,
        run.tenantId,
        "Gagal membuat langkah eksekusi.",
        run.dedupKey
      );
      return;
    }

    try {
      // Charge the module before it executes: the work (including any LLM
      // call) is about to run. Trigger and end are not billable.
      if (node.type !== "trigger" && node.type !== "end") {
        if (creditsRemaining <= 0) {
          await failRun(
            run.id,
            run.tenantId,
            "Kredit AI bulan ini habis di paket tenant."
          );
          return;
        }
        try {
          const charged = await chargeCredits({
            tenantId: run.tenantId,
            source: "SCENARIO_MODULE",
            refId: step.id,
            limit: credits?.limit ?? null,
          });
          if (!charged) {
            await prisma.scenarioRunStep
              .update({
                where: { id: step.id },
                data: {
                  status: "FAILED",
                  error: "Kredit AI bulan ini habis.",
                  completedAt: new Date(),
                },
              })
              .catch(() => undefined);
            await failRun(
              run.id,
              run.tenantId,
              "Kredit AI bulan ini habis di paket tenant."
            );
            return;
          }
          creditsRemaining -= 1;
        } catch (err) {
          // M12: fail-open, mirroring the credit check above - a transient
          // ledger error must not fail the whole run.
          console.error(
            `[scenario] credit charge failed for run ${run.id} step ${step.id}:`,
            err
          );
        }
      }

      const transition = await executeNode(node, {
        runId: run.id,
        stepId: step.id,
        tenantId: run.tenantId,
        conversationId: run.conversationId,
        context,
        graph,
      });

      const stepStatus: ScenarioRunStatus =
        transition.kind === "wait" || transition.kind === "waitChoice"
          ? "WAITING"
          : "COMPLETED";
      await prisma.scenarioRunStep.update({
        where: { id: step.id },
        data: {
          status: stepStatus,
          result: transition.result ?? Prisma.DbNull,
          completedAt: new Date(),
        },
      });

      if (transition.kind === "end") {
        await prisma.scenarioRun.update({
          where: { id: run.id },
          data: { status: "COMPLETED", currentNodeId: null, context: toJsonValue(context) },
        });
        return;
      }

      if (transition.kind === "wait") {
        const resumeAt = new Date(Date.now() + transition.durationMs);
        await prisma.scenarioRun.update({
          where: { id: run.id },
          data: {
            status: "WAITING",
            currentNodeId: transition.nextNodeId,
            resumeAt,
            context: toJsonValue(context),
          },
        });
        return; // paused; cron resumes
      }

      if (transition.kind === "waitChoice") {
        // resumeAt=null marks a choice wait; conversationInbound resumes it
        // when the customer selects an option.
        await prisma.scenarioRun.update({
          where: { id: run.id },
          data: {
            status: "WAITING",
            currentNodeId: transition.nodeId,
            resumeAt: null,
            context: toJsonValue(context),
          },
        });
        return;
      }

      // continue
      currentNodeId = transition.nextNodeId;
      // Persist progress so a crash between nodes resumes from the right place.
      await prisma.scenarioRun.update({
        where: { id: run.id },
        data: { currentNodeId, context: toJsonValue(context) },
      });
    } catch (err) {
      // Scrub before persisting (audit run-1, smtp-ssrf-port-probe): raw
      // error strings can echo backend internals (SMTP connect targets,
      // provider response bodies) into STAFF-readable step/audit rows. Full
      // detail stays in the server log.
      const message = scrubNodeError(err);
      await prisma.scenarioRunStep.update({
        where: { id: step.id },
        data: { status: "FAILED", error: message, completedAt: new Date() },
      });
      await failRun(run.id, run.tenantId, message);
      console.error(`[scenario] node ${node.type} (${node.id}) threw for run ${run.id}:`, err);
      return;
    }
  }

  if (iterations >= MAX_NODES_PER_ADVANCE) {
    await failRun(run.id, run.tenantId, "Loop terlalu panjang - kemungkinan siklus.");
  }
}

// Node failure messages normalized to a closed set (audit run-1): classify by
// the node's own vocabulary, never the exception text.
function scrubNodeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  if (/timeout/i.test(raw)) return "Waktu tunggu habis.";
  if (/ENOTFOUND|dns/i.test(raw)) return "Host tujuan tidak dapat diselesaikan.";
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/i.test(raw)) {
    return "Koneksi ke layanan eksternal gagal.";
  }
  if (/401|403|unauthor|auth/i.test(raw)) return "Autentikasi layanan eksternal gagal.";
  return "Node gagal dijalankan.";
}

async function failRun(
  runId: string,
  tenantId: string,
  message: string,
  releaseDedupKey?: string
): Promise<void> {
  await prisma.scenarioRun
    .update({
      where: { id: runId },
      data: {
        status: "FAILED",
        ...(releaseDedupKey !== undefined
          ? { dedupKey: `${releaseDedupKey}:failed:${runId}` }
          : {}),
      },
    })
    .catch(() => undefined);
  await logAction({
    tenantId,
    agentId: null,
    action: "scenario.run_failed",
    entityType: "ScenarioRun",
    entityId: runId,
    approvalStatus: "NONE",
    afterValue: { error: message },
  }).catch(() => undefined);
}

// ─────────────────────────── Node executors ───────────────────────────

async function executeNode(
  node: ScenarioNode,
  ctx: {
    runId: string;
    stepId: string;
    tenantId: string;
    conversationId: string;
    context: RunContext;
    graph: ScenarioGraph;
  }
): Promise<Transition> {
  switch (node.type) {
    case "trigger":
      return { kind: "continue", nextNodeId: nextOf(ctx.graph, node.id) };

    case "send": {
      const body = interpolate(node.data.body, ctx.context);
      // Owner request 2026-11-18: optional destination override. `to` is
      // interpolated first so {{customer_phone}} resolves to the run's
      // customer; a raw number sends to that number instead.
      const to = node.data.to ? interpolate(node.data.to, ctx.context).trim() : "";
      const result = await sendScenarioMessage({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        body,
        ...(to ? { to } : {}),
      });
      return {
        kind: "continue",
        nextNodeId: nextOf(ctx.graph, node.id),
        result: { sent: result.sent, skippedWindow: result.skippedWindow, ...(to ? { to } : {}) },
      };
    }

    case "wait": {
      const next = nextOf(ctx.graph, node.id);
      return { kind: "wait", nextNodeId: next, durationMs: node.data.durationMs };
    }

    case "menu": {
      const body = interpolate(node.data.body, ctx.context);
      const options = node.data.options.map((o) => ({
        id: o.id,
        label: interpolate(o.label, ctx.context),
      }));
      const result = await sendScenarioOptions({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        body,
        buttonLabel: node.data.buttonLabel,
        options,
      });
      if (!result.sent) {
        return {
          kind: "end",
          result: { sent: false, skippedWindow: result.skippedWindow },
        };
      }
      return {
        kind: "waitChoice",
        nodeId: node.id,
        result: { sent: true, options: options.map((o) => o.id) },
      };
    }

    case "condition": {
      const branch = evaluateCondition(node, ctx.context);
      const target = edgeByHandle(ctx.graph, node.id, branch ? "true" : "false");
      if (!target) throw new Error(`Condition ${node.id} tidak memiliki cabang ${branch}.`);
      return { kind: "continue", nextNodeId: target };
    }

    case "tag": {
      await applyScenarioTag(ctx.tenantId, ctx.conversationId, node.data.tagName);
      return { kind: "continue", nextNodeId: nextOf(ctx.graph, node.id), result: { tag: node.data.tagName } };
    }

    case "ai": {
      const prompt = interpolate(node.data.prompt, ctx.context);
      const generated = await generateScenarioBody(
        ctx.tenantId,
        ctx.conversationId,
        prompt,
        ctx.stepId
      );
      if (!generated) {
        return {
          kind: "continue",
          nextNodeId: nextOf(ctx.graph, node.id),
          result: { sent: false, skipped: "llm" },
        };
      }
      const result = await sendScenarioMessage({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        body: generated.slice(0, 4096),
      });
      return {
        kind: "continue",
        nextNodeId: nextOf(ctx.graph, node.id),
        result: { sent: result.sent, skippedWindow: result.skippedWindow, body: generated },
      };
    }

    case "setStage": {
      try {
        const moved = await setConversationStage({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          stageName: node.data.stageName,
          reason: "scenario",
        });
        return {
          kind: "continue",
          nextNodeId: nextOf(ctx.graph, node.id),
          result: { stageName: node.data.stageName, dealId: moved.dealId },
        };
      } catch (err) {
        // Not a run failure: an invalid stage name or a terminal-stage deal is
        // a config/runtime state the owner should see and fix - audited, and
        // the rest of the flow (e.g. the send) still runs.
        const message = err instanceof Error ? err.message : "Gagal mengubah tahap deal.";
        await logAction({
          tenantId: ctx.tenantId,
          agentId: null,
          action: "scenario.stage_skipped",
          entityType: "Conversation",
          entityId: ctx.conversationId,
          approvalStatus: "NONE",
          afterValue: { stageName: node.data.stageName, error: message },
        });
        return {
          kind: "continue",
          nextNodeId: nextOf(ctx.graph, node.id),
          result: { stageName: node.data.stageName, moved: false, error: message },
        };
      }
    }

    case "assign": {
      // Resolve the member fresh at runtime - a userId captured at config time
      // may since have been removed. Tenant-scoped lookup; skip + audit if gone.
      const user = await prisma.user.findFirst({
        where: { id: node.data.userId, tenantId: ctx.tenantId },
        select: { id: true, name: true, email: true },
      });
      if (!user) {
        await logAction({
          tenantId: ctx.tenantId,
          agentId: null,
          action: "scenario.assign_skipped",
          entityType: "Conversation",
          entityId: ctx.conversationId,
          approvalStatus: "NONE",
          afterValue: { userId: node.data.userId, reason: "Anggota tim tidak ditemukan." },
        });
        return {
          kind: "continue",
          nextNodeId: nextOf(ctx.graph, node.id),
          result: { assignedTo: null, skipped: "user_not_found" },
        };
      }
      // assignConversation enforces the assignedAgent XOR assignee invariant,
      // stands the AI down, and writes its own conversation.assign audit row.
      await assignConversation(ctx.conversationId, ctx.tenantId, { userId: user.id });
      return {
        kind: "continue",
        nextNodeId: nextOf(ctx.graph, node.id),
        result: { assignedTo: user.id, assignedToName: user.name ?? user.email },
      };
    }

    case "email": {
      const to = await resolveContactEmail(ctx.tenantId, ctx.conversationId);
      // Tenant's own provider first; platform SMTP (admin console) is the
      // fallback (owner request 2026-11-10).
      const provider = await resolveEmailProvider(ctx.tenantId);
      if (!to || !provider) {
        await logAction({
          tenantId: ctx.tenantId,
          agentId: null,
          action: "scenario.email_skipped",
          entityType: "Conversation",
          entityId: ctx.conversationId,
          approvalStatus: "NONE",
          afterValue: {
            subject: node.data.subject,
            reason: !to
              ? "Kontak tidak memiliki email."
              : "Email belum diatur (tenant maupun platform).",
          },
        });
        return {
          kind: "continue",
          nextNodeId: nextOf(ctx.graph, node.id),
          result: { sent: false, skipped: !to ? "no_contact_email" : "provider_not_configured" },
        };
      }
      const subject = interpolate(node.data.subject, ctx.context);
      const text = interpolate(node.data.body, ctx.context);
      const info = await sendEmailWithProvider(provider, { to, subject, text });
      await logAction({
        tenantId: ctx.tenantId,
        agentId: null,
        action: "scenario.email_sent",
        entityType: "Conversation",
        entityId: ctx.conversationId,
        approvalStatus: "NONE",
        afterValue: { to, subject, provider: provider.type, messageId: info.messageId },
      });
      return {
        kind: "continue",
        nextNodeId: nextOf(ctx.graph, node.id),
        result: { sent: true, to },
      };
    }

    case "end":
      return { kind: "end" };
  }
}

// Single outgoing edge target (trigger/send/wait/tag have one plain edge).
function nextOf(graph: ScenarioGraph, nodeId: string): string {
  const edge = graph.edges.find((e) => e.source === nodeId && !e.sourceHandle);
  if (!edge) throw new Error(`Node ${nodeId} tidak memiliki edge keluar.`);
  return edge.target;
}

function edgeByHandle(
  graph: ScenarioGraph,
  nodeId: string,
  handle: "true" | "false"
): string | null {
  const edge = graph.edges.find((e) => e.source === nodeId && e.sourceHandle === handle);
  return edge ? edge.target : null;
}

function evaluateCondition(
  node: Extract<ScenarioNode, { type: "condition" }>,
  context: RunContext
): boolean {
  const raw = context[node.data.field];
  const present = raw !== undefined && raw !== null && raw !== "";
  const v = node.data.value;
  switch (node.data.operator) {
    case "is_set":
      return present;
    case "is_not_set":
      return !present;
    case "equals":
      return present ? String(raw) === v : false;
    case "not_equals":
      return present ? String(raw) !== v : true;
    case "contains":
      return present ? String(raw).includes(v) : false;
    case "greater_than":
      return present ? Number(raw) > Number(v) : false;
    case "less_than":
      return present ? Number(raw) < Number(v) : false;
  }
}

// Apply a tag from a scenario Tag node. Auto-creates the Tag for the tenant if
// it doesn't exist. Does NOT emit conversation.tagged - that would let a
// scenario's Tag node re-trigger other ON_TAG_ADDED scenarios and loop.
async function applyScenarioTag(
  tenantId: string,
  conversationId: string,
  tagName: string
): Promise<void> {
  const tag = await prisma.tag.upsert({
    where: { tenantId_name: { tenantId, name: tagName } },
    update: {},
    create: { tenantId, name: tagName },
  });
  await prisma.conversationTag.upsert({
    where: { conversationId_tagId: { conversationId, tagId: tag.id } },
    update: {},
    create: { tenantId, conversationId, tagId: tag.id },
  });
}

// ─────────────────────────── AI node generation ───────────────────────────

// Fixed, bounded system prompt for the ai node - the scenario author's prompt
// is the user message; this frames the output as a plain WhatsApp message body
// so the model never wraps it in quotes/markdown/explanations.
const AI_NODE_SYSTEM_PROMPT =
  "Kamu menulis satu pesan WhatsApp customer service untuk pelanggan UMKM Indonesia. " +
  "Tulis HANYA isi pesan - tanpa judul, tanpa tanda kutip, tanpa penjelasan tambahan. " +
  "Maksimal sekitar 600 karakter, Bahasa Indonesia yang ramah dan sopan. " +
  "Gunakan hanya fakta yang ada pada prompt; jangan mengarang harga, stok, atau kebijakan.";

// Generate a message body for the ai node. Returns null when the LLM is not
// configured or generation fails - the node is skipped + audited and the run
// continues (an LLM hiccup must not kill the rest of the flow).
async function generateScenarioBody(
  tenantId: string,
  conversationId: string,
  prompt: string,
  stepId: string
): Promise<string | null> {
  if (!isTextLlmConfigured()) {
    await logAction({
      tenantId,
      agentId: null,
      action: "scenario.ai_skipped",
      entityType: "Conversation",
      entityId: conversationId,
      approvalStatus: "NONE",
      afterValue: { reason: "LLM teks belum dikonfigurasi (LLM_API_KEY).", prompt },
    });
    return null;
  }
  try {
    return await generateText(
      { system: AI_NODE_SYSTEM_PROMPT, prompt },
      { tenantId, refId: stepId }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal generate teks.";
    await logAction({
      tenantId,
      agentId: null,
      action: "scenario.ai_skipped",
      entityType: "Conversation",
      entityId: conversationId,
      approvalStatus: "NONE",
      afterValue: { reason: message, prompt },
    });
    return null;
  }
}

// Resolve the customer's email for the email node: the conversation's linked
// Contact, falling back to the tenant's Contact with the same phone.
// Tenant-scoped; returns null when no email is on file.
async function resolveContactEmail(
  tenantId: string,
  conversationId: string
): Promise<string | null> {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId },
    select: { contactId: true, customerPhone: true },
  });
  if (!conv) return null;
  const contact = conv.contactId
    ? await prisma.contact.findFirst({
        where: { id: conv.contactId, tenantId },
        select: { email: true },
      })
    : await prisma.contact.findFirst({
        where: { tenantId, phone: conv.customerPhone },
        select: { email: true },
      });
  const email = contact?.email?.trim();
  return email ? email : null;
}



// ─────────────────────────── Scenario send ───────────────────────────

async function sendScenarioMessage(input: {
  tenantId: string;
  conversationId: string;
  body: string;
  // Optional destination override (owner request 2026-11-18): a raw phone
  // number (or a {{tag}} that resolved to one). Empty/absent = the run's
  // conversation customer.
  to?: string;
}): Promise<{ sent: boolean; skippedWindow: boolean }> {
  const conv = await prisma.conversation.findFirst({
    where: { id: input.conversationId, tenantId: input.tenantId },
    include: { channel: true },
  });
  if (!conv || conv.channel.status !== "CONNECTED") {
    await logAction({
      tenantId: input.tenantId,
      agentId: null,
      action: "scenario.send_skipped_no_channel",
      entityType: "Message",
      entityId: input.conversationId,
      approvalStatus: "NONE",
      customerPhone: conv?.customerPhone,
      afterValue: { reason: "Conversation or channel missing/disconnected" },
    });
    return { sent: false, skippedWindow: false };
  }

  // Destination resolution: default = the run's conversation. A `to` override
  // normalizes the number (08xx -> 628xx, same rule as campaigns/JID), then
  // finds or creates the destination conversation on the same channel so the
  // message lands in that customer's thread (and its 24h window applies).
  let targetConversationId = input.conversationId;
  let targetPhone = conv.customerPhone;
  if (input.to) {
    const digits = input.to.replace(/\D/g, "");
    const normalized = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
    if (!normalized) {
      await logAction({
        tenantId: input.tenantId,
        agentId: null,
        action: "scenario.send_skipped_no_channel",
        entityType: "Message",
        entityId: input.conversationId,
        approvalStatus: "NONE",
        afterValue: { reason: "Destination number empty after normalization", to: input.to },
      });
      return { sent: false, skippedWindow: false };
    }
    if (normalized !== conv.customerPhone.replace(/\D/g, "")) {
      const { conversation: dest } = await findOrCreateConversation(
        input.tenantId,
        conv.channelId,
        normalized
      );
      targetConversationId = dest.id;
    }
    targetPhone = normalized;
  }

  // Cloud API 24h customer-service window. Out-of-window → skip + audit
  // (never silently drop, never send into a Meta rejection). Baileys bypasses.
  if (conv.channel.provider === "CLOUD_API") {
    const lastInbound = await prisma.message.findFirst({
      where: { conversationId: targetConversationId, direction: "INBOUND" },
      orderBy: { createdAt: "desc" },
    });
    const withinWindow =
      !!lastInbound &&
      Date.now() - lastInbound.createdAt.getTime() <= CLOUD_API_WINDOW_MS;
    if (!withinWindow) {
      await logAction({
        tenantId: input.tenantId,
        agentId: null,
        action: "scenario.send_skipped_window",
        entityType: "Message",
        entityId: targetConversationId,
        approvalStatus: "NONE",
        customerPhone: targetPhone,
        afterValue: { reason: "24h window closed on Cloud API", body: input.body },
      });
      return { sent: false, skippedWindow: true };
    }
  }

  const provider = getProvider(conv.channel);
  const sendResult = await provider.sendText({ to: targetPhone, body: input.body });

  const message = await prisma.message.create({
    data: {
      tenantId: input.tenantId,
      conversationId: targetConversationId,
      direction: "OUTBOUND",
      senderType: "SCENARIO",
      body: input.body,
      waMessageId: sendResult.waMessageId,
    },
  });

  await prisma.conversation.update({
    where: { id: targetConversationId },
    data: { lastMessageAt: new Date() },
  });

  await logAction({
    tenantId: input.tenantId,
    agentId: null,
    action: "scenario.send",
    entityType: "Message",
    entityId: message.id,
    approvalStatus: "NONE",
    customerPhone: targetPhone,
    afterValue: { body: input.body, waMessageId: sendResult.waMessageId },
  });

  return { sent: true, skippedWindow: false };
}

async function sendScenarioOptions(input: {
  tenantId: string;
  conversationId: string;
  body: string;
  buttonLabel: string;
  options: Array<{ id: string; label: string }>;
}): Promise<{ sent: boolean; skippedWindow: boolean }> {
  const conv = await prisma.conversation.findFirst({
    where: { id: input.conversationId, tenantId: input.tenantId },
    include: { channel: true },
  });
  if (!conv || conv.channel.status !== "CONNECTED") {
    await logAction({
      tenantId: input.tenantId,
      agentId: null,
      action: "scenario.send_skipped_no_channel",
      entityType: "Message",
      entityId: input.conversationId,
      approvalStatus: "NONE",
      customerPhone: conv?.customerPhone,
      afterValue: { reason: "Conversation or channel missing/disconnected" },
    });
    return { sent: false, skippedWindow: false };
  }

  if (conv.channel.provider === "CLOUD_API") {
    const lastInbound = await prisma.message.findFirst({
      where: { conversationId: input.conversationId, direction: "INBOUND" },
      orderBy: { createdAt: "desc" },
    });
    const withinWindow =
      !!lastInbound &&
      Date.now() - lastInbound.createdAt.getTime() <= CLOUD_API_WINDOW_MS;
    if (!withinWindow) {
      await logAction({
        tenantId: input.tenantId,
        agentId: null,
        action: "scenario.send_skipped_window",
        entityType: "Message",
        entityId: input.conversationId,
        approvalStatus: "NONE",
        customerPhone: conv.customerPhone,
        afterValue: { reason: "24h window closed on Cloud API", body: input.body },
      });
      return { sent: false, skippedWindow: true };
    }
  }

  const provider = getProvider(conv.channel);
  const sendResult = await provider.sendOptions({
    to: conv.customerPhone,
    body: input.body,
    buttonLabel: input.buttonLabel,
    options: input.options,
  });

  const storedBody = formatMenuBody(input.body, input.options);
  const message = await prisma.message.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      direction: "OUTBOUND",
      senderType: "SCENARIO",
      body: storedBody,
      waMessageId: sendResult.waMessageId,
    },
  });
  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { lastMessageAt: new Date() },
  });
  await logAction({
    tenantId: input.tenantId,
    agentId: null,
    action: "scenario.menu",
    entityType: "Message",
    entityId: message.id,
    approvalStatus: "NONE",
    customerPhone: conv.customerPhone,
    afterValue: {
      body: input.body,
      buttonLabel: input.buttonLabel,
      options: input.options,
      waMessageId: sendResult.waMessageId,
    },
  });
  return { sent: true, skippedWindow: false };
}

// Resume every waiting Menu run on this conversation whose option matches the
// inbound reply. Atomic claim (status WAITING, resumeAt null) prevents a
// duplicate webhook delivery from advancing the same run twice.
async function resumeWaitingMenuRun(e: ConversationInboundEvent): Promise<void> {
  await withTenantContext(e.tenantId, async () => {
    const runs = await prisma.scenarioRun.findMany({
      where: {
        tenantId: e.tenantId,
        conversationId: e.conversationId,
        status: "WAITING",
        resumeAt: null,
      },
      include: { scenario: true },
      take: 20,
    });
    for (const run of runs) {
      if (!run.scenario || run.scenario.status !== "ACTIVE" || !run.currentNodeId) {
        continue;
      }
      const graphParsed = scenarioGraphSchema.safeParse(run.scenario.graph);
      if (!graphParsed.success) continue;
      const graph = graphParsed.data;
      const node = graph.nodes.find((n) => n.id === run.currentNodeId);
      if (!node || node.type !== "menu") continue;
      const option = matchMenuOption(node.data.options, {
        body: e.body,
        ...(e.interactive ? { interactive: e.interactive } : {}),
      });
      if (!option) continue;
      const edge = graph.edges.find(
        (ed) => ed.source === node.id && ed.sourceHandle === option.id
      );
      if (!edge) continue;
      const contextParsed = runContextSchema.safeParse(run.context);
      const context = contextParsed.success ? contextParsed.data : {};
      const nextContext = {
        ...context,
        selected_option_id: option.id,
        selected_option_title: option.label,
        selected_option_message_id: e.messageId,
      };
      const claimed = await prisma.scenarioRun.updateMany({
        where: { id: run.id, status: "WAITING", resumeAt: null },
        data: {
          status: "RUNNING",
          currentNodeId: edge.target,
          resumeAt: null,
          context: toJsonValue(nextContext),
        },
      });
      if (claimed.count === 1) {
        void scheduleAdvance(run.id).catch((err: unknown) =>
          console.error(`[scenario] menu resume ${run.id} threw:`, err)
        );
      }
    }
  });
}

// ─────────────────────────── Interpolation ───────────────────────────
// Replace {{variable}} tokens with run-context values. Missing variables are
// dropped (empty string) so a send never crashes on a missing field. Variable
// names are identifier-restricted so no arbitrary content can ride inside a
// token; values are String()'d - no HTML, no eval, no injection surface.
// L8: values are customer-controlled (name, message text) - control characters
// are stripped and the value capped at 500 chars before it reaches the prompt
// or a message body.
const INTERPOLATED_VALUE_MAX = 500;

export function interpolate(body: string, context: RunContext): string {
  return body.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_match, name: string) => {
    const v = context[name];
    if (v === null || v === undefined) return "";
    return String(v)
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, INTERPOLATED_VALUE_MAX);
  });
}

// ─────────────────────────── Resume tick (node-cron) ───────────────────────────
// Called every minute by the scheduler. Resumes WAITING runs whose resumeAt has
// passed (Wait nodes) and deferred-at-cap runs (resumeAt=now). Bounded: each
// resumed run goes through scheduleAdvance, which respects the concurrency cap.
export async function resumePausedRuns(): Promise<void> {
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_MS);
  const stale = await withSystemContext(async () =>
    prisma.scenarioRun.findMany({
      where: { status: "RUNNING", updatedAt: { lt: staleCutoff } },
      select: { id: true, tenantId: true, dedupKey: true },
      take: 50,
    })
  );
  for (const run of stale) {
    await withTenantContext(run.tenantId, async () => {
      const changed = await prisma.scenarioRun.updateMany({
        where: { id: run.id, status: "RUNNING", updatedAt: { lt: staleCutoff } },
        data: {
          status: "FAILED",
          dedupKey: `${run.dedupKey}:stale:${run.id}`,
        },
      });
      if (changed.count !== 1) return;
      await prisma.scenarioRunStep.updateMany({
        where: { runId: run.id, status: "RUNNING" },
        data: { status: "FAILED", error: "Proses terhenti sebelum selesai.", completedAt: new Date() },
      });
      await logAction({
        tenantId: run.tenantId,
        agentId: null,
        action: "scenario.run_stale_failed",
        entityType: "ScenarioRun",
        entityId: run.id,
        approvalStatus: "NONE",
        afterValue: { reason: "stale_running_recovered" },
      }).catch(() => undefined);
    });
  }
  const staleChoiceCutoff = new Date(Date.now() - CHOICE_WAIT_TIMEOUT_MS);
  const staleChoices = await withSystemContext(async () =>
    prisma.scenarioRun.findMany({
      where: {
        status: "WAITING",
        resumeAt: null,
        updatedAt: { lt: staleChoiceCutoff },
      },
      select: { id: true, tenantId: true },
      take: 50,
    })
  );
  for (const run of staleChoices) {
    await withTenantContext(run.tenantId, async () => {
      const changed = await prisma.scenarioRun.updateMany({
        where: { id: run.id, status: "WAITING", resumeAt: null },
        data: { status: "FAILED" },
      });
      if (changed.count !== 1) return;
      await logAction({
        tenantId: run.tenantId,
        agentId: null,
        action: "scenario.run_stale_failed",
        entityType: "ScenarioRun",
        entityId: run.id,
        approvalStatus: "NONE",
        afterValue: { reason: "menu_choice_timeout" },
      }).catch(() => undefined);
    });
  }
  const due = await withSystemContext(async () =>
    prisma.scenarioRun.findMany({
      where: { status: "WAITING", resumeAt: { lte: new Date() } },
      take: 50, // bounded per tick; remaining picked up next tick
    })
  );
  for (const run of due) {
    void scheduleAdvance(run.id).catch((err: unknown) =>
      console.error(`[scenario] resume ${run.id} threw:`, err)
    );
  }
}

// ─────────────────────────── Scheduler-driven triggers ───────────────────────────
// ON_SCHEDULE and ON_NO_REPLY are not event-bus driven - the every-minute
// scheduler tick calls runScheduledTriggers(), which decides per scenario
// whether the current minute is a firing minute and creates one run per
// target conversation (deduped per conversation per day, bounded per fire).

// Schedule times are interpreted in this timezone (the target market), not
// the server clock - a 10:00 promo fires at 10:00 WIB regardless of VPS TZ.
const SCHEDULE_TZ = process.env.SCENARIO_SCHEDULE_TZ ?? "Asia/Jakarta";

// Upper bound on conversations per scheduled fire / per no-reply scan. A
// blast past this cap is truncated (most-recent first) + audited - never a
// silent drop, never an unbounded fan-out.
const SCHEDULE_TARGET_CAP = 100;

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

function nowInScheduleTz(now: Date): {
  hour: number;
  minute: number;
  weekday: number;
  date: string;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: SCHEDULE_TZ,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    weekday: WEEKDAY_INDEX[get("weekday")] ?? 0,
    date: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

// Called every minute by the scheduler, alongside resumePausedRuns.
export async function runScheduledTriggers(): Promise<void> {
  const now = nowInScheduleTz(new Date());
  const time = `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`;

  // Cross-tenant trigger scans run in the bypass context (PRD 16 SEC-1);
  // fireFor* enters each scenario's tenant context.
  const scheduled = await withSystemContext(async () =>
    prisma.scenario.findMany({
      where: { triggerType: "ON_SCHEDULE", status: "ACTIVE" },
    })
  );
  for (const scenario of scheduled) {
    const cfg = parseTriggerConfig(scenario.triggerConfig);
    if (!cfg?.scheduleTime) continue;
    if (cfg.scheduleTime !== time) continue;
    const days = cfg.scheduleDays ?? [];
    if (days.length > 0 && !days.includes(now.weekday)) continue;
    await fireForConversations(scenario, {
      dedupPrefix: `sched:${now.date}`,
      tagFilter: cfg.tagName ?? null,
    });
  }

  // ON_NO_REPLY: conversations where OUR last message has gone unanswered for
  // longer than the configured silence window. At most one run per
  // conversation per day (dedup key carries the date).
  const noReply = await withSystemContext(async () =>
    prisma.scenario.findMany({
      where: { triggerType: "ON_NO_REPLY", status: "ACTIVE" },
    })
  );
  for (const scenario of noReply) {
    const cfg = parseTriggerConfig(scenario.triggerConfig);
    if (!cfg?.noReplyAfterMinutes) continue;
    await fireForSilentConversations(scenario, cfg.noReplyAfterMinutes, now.date);
  }
}

// ON_SCHEDULE targets: the tenant's OPEN conversations on CONNECTED channels,
// optionally narrowed to a tag (e.g. only customers tagged "promo"). Most
// recent activity first; capped at SCHEDULE_TARGET_CAP per fire.
async function fireForConversations(
  scenario: { id: string; tenantId: string; channelId: string | null },
  opts: { dedupPrefix: string; tagFilter: string | null }
): Promise<void> {
  // SEC-4 + RLS (PRD 16): no fire for a suspended tenant; the conversation
  // scan and run creation run in the scenario's tenant context.
  if (!(await tenantActive(scenario.tenantId))) return;
  await withTenantContext(scenario.tenantId, async () => {
    const convs = await prisma.conversation.findMany({
    where: {
      tenantId: scenario.tenantId,
      status: "OPEN",
      channel: { status: "CONNECTED" },
      ...(scenario.channelId ? { channelId: scenario.channelId } : {}),
      ...(opts.tagFilter
        ? { tags: { some: { tag: { name: opts.tagFilter } } } }
        : {}),
    },
    include: { contact: true },
    orderBy: { lastMessageAt: "desc" },
    take: SCHEDULE_TARGET_CAP,
  });
  if (convs.length === 0) return;
  if (convs.length === SCHEDULE_TARGET_CAP) {
    await logAction({
      tenantId: scenario.tenantId,
      agentId: null,
      action: "scenario.schedule_capped",
      entityType: "Scenario",
      entityId: scenario.id,
      approvalStatus: "NONE",
      afterValue: { cap: SCHEDULE_TARGET_CAP, note: "Target percakapan dipangkas ke 100 terbaru." },
    }).catch(() => undefined);
  }
  for (const conv of convs) {
    const runId = await createRunOnce(
      scenario,
      conv.id,
      `${opts.dedupPrefix}:${conv.id}`,
      {
        customer_name: conv.contact?.name ?? "",
        customer_phone: conv.customerPhone,
        conversation_id: conv.id,
      }
    );
    if (runId) {
      void scheduleAdvance(runId).catch((err: unknown) =>
        console.error(`[scenario] scheduleAdvance ${runId} threw:`, err)
      );
    }
    }
  });
}

// ON_NO_REPLY targets: OPEN conversations on CONNECTED channels whose last
// activity is older than the silence window AND whose latest message is
// OUTBOUND (we replied; the customer never did). Oldest first. Conversations
// already nudged today are filtered out BEFORE the per-conversation last-
// message lookup so the every-minute scan stays cheap after the first pass.
async function fireForSilentConversations(
  scenario: { id: string; tenantId: string; channelId: string | null },
  afterMinutes: number,
  dateKey: string
): Promise<void> {
  // SEC-4 + RLS (PRD 16): same guard and context as fireForConversations.
  if (!(await tenantActive(scenario.tenantId))) return;
  await withTenantContext(scenario.tenantId, async () => {
    const cutoff = new Date(Date.now() - afterMinutes * 60 * 1000);
    const prefix = `noreply:${dateKey}:`;
    const channelId = scenario.channelId ?? null;
    const candidates = await tenantRaw(
      scenario.tenantId,
      prisma.$queryRaw<Array<{ id: string }>>`
        SELECT c.id
        FROM "Conversation" c
        JOIN LATERAL (
          SELECT m.direction
          FROM "Message" m
          WHERE m."tenantId" = ${scenario.tenantId}
            AND m."conversationId" = c.id
          ORDER BY m."createdAt" DESC
          LIMIT 1
        ) last_msg ON true
        WHERE c."tenantId" = ${scenario.tenantId}
          AND c.status = 'OPEN'
          AND c."lastMessageAt" <= ${cutoff}
          AND (${channelId}::text IS NULL OR c."channelId" = ${channelId})
          AND c."channelId" IN (
            SELECT ch.id FROM "Channel" ch
            WHERE ch."tenantId" = ${scenario.tenantId} AND ch.status = 'CONNECTED'
          )
          AND last_msg.direction = 'OUTBOUND'
          AND NOT EXISTS (
            SELECT 1 FROM "ScenarioRun" r
            WHERE r."scenarioId" = ${scenario.id}
              AND r."dedupKey" = ${prefix} || c.id
          )
        ORDER BY c."lastMessageAt" ASC
        LIMIT ${SCHEDULE_TARGET_CAP}
      `
    );
    if (candidates.length === 0) return;
    const convRows = await prisma.conversation.findMany({
      where: {
        tenantId: scenario.tenantId,
        id: { in: candidates.map((c) => c.id) },
      },
      include: { contact: true },
    });
    const byId = new Map(convRows.map((c) => [c.id, c]));
    for (const candidate of candidates) {
      const conv = byId.get(candidate.id);
      if (!conv) continue;
      const runId = await createRunOnce(scenario, conv.id, `${prefix}${conv.id}`, {
        customer_name: conv.contact?.name ?? "",
        customer_phone: conv.customerPhone,
        conversation_id: conv.id,
      });
      if (runId) {
        void scheduleAdvance(runId).catch((err: unknown) =>
          console.error(`[scenario] scheduleAdvance ${runId} threw:`, err)
        );
      }
    }
  });
}

// ─────────────────────────── Helpers ───────────────────────────

function parseTriggerConfig(raw: unknown): TriggerConfig | null {
  const parsed = triggerConfigSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data;
}
