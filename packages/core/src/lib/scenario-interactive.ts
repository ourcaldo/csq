import { z } from "zod";
import prisma from "@attcos/core/lib/db";
import { withTenantContext } from "@attcos/core/lib/tenant-context";
import { getTenantEntitlements } from "@attcos/core/lib/entitlements";
import { scenarioGraphSchema } from "@attcos/core/types/scenario";

// Shared helpers for scenario Menu nodes (interactive list choices). Kept
// separate from scenario-engine so the webhook/Baileys ingest paths can ask
// whether a scenario owns the first reply without importing the engine and
// creating a provider/agent-loop import cycle.

export const MENU_MAX_OPTIONS = 10;

const solvedSettingsSchema = z
  .object({
    solvedAt: z.string().optional(),
    sessionClosedAt: z.string().optional(),
  })
  .passthrough();

// Latest solve timestamp stored in Conversation.settings (manual status change
// or auto-close sessionClosedAt). Used by ON_MESSAGE re-arm to let a solved
// conversation trigger again even before the time window elapses.
export function solvedAtFromSettings(settings: unknown): Date | null {
  const parsed = solvedSettingsSchema.safeParse(settings ?? {});
  if (!parsed.success) return null;
  const times = [parsed.data.solvedAt, parsed.data.sessionClosedAt]
    .map((v) => (v ? new Date(v) : null))
    .filter((d): d is Date => !!d && Number.isFinite(d.getTime()));
  if (times.length === 0) return null;
  return new Date(Math.max(...times.map((d) => d.getTime())));
}

export type MenuOptionLike = { id: string; label: string };

export function formatMenuBody(body: string, options: readonly MenuOptionLike[]): string {
  return [
    body,
    "",
    ...options.map((o, i) => `${i + 1}. ${o.label}`),
  ].join("\n");
}

export function matchMenuOption(
  options: readonly MenuOptionLike[],
  input: { body: string; interactive?: { id: string; title: string } }
): MenuOptionLike | null {
  if (input.interactive) {
    const byId = options.find((o) => o.id === input.interactive?.id);
    if (byId) return byId;
  }
  const raw = input.body.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const byText = options.find(
    (o) => o.id.toLowerCase() === lower || o.label.trim().toLowerCase() === lower
  );
  if (byText) return byText;
  const index = Number.parseInt(raw, 10);
  if (Number.isInteger(index) && index >= 1 && index <= options.length) {
    return options[index - 1] ?? null;
  }
  return null;
}

async function activeMenuScenarioExists(
  tenantId: string,
  triggers: Array<"ON_NEW_CONVERSATION" | "ON_MESSAGE">,
  channelId: string
): Promise<boolean> {
  const entitlements = await getTenantEntitlements(tenantId);
  if (!entitlements.features.includes("scenarios")) return false;
  return withTenantContext(tenantId, async () => {
    const scenarios = await prisma.scenario.findMany({
      where: {
        tenantId,
        triggerType: { in: triggers },
        status: "ACTIVE",
        OR: [{ channelId: null }, { channelId }],
      },
      select: { graph: true },
    });
    for (const s of scenarios) {
      const parsed = scenarioGraphSchema.safeParse(s.graph);
      if (parsed.success && parsed.data.nodes.some((n) => n.type === "menu")) {
        return true;
      }
    }
    return false;
  });
}

// True when an active new-conversation or per-message scenario sends a Menu
// node. The webhook/Baileys ingest then lets the scenario own the reply instead
// of firing a parallel AI auto-reply.
export async function shouldScenarioOwnNewConversation(
  tenantId: string,
  channelId: string
): Promise<boolean> {
  return activeMenuScenarioExists(
    tenantId,
    ["ON_NEW_CONVERSATION", "ON_MESSAGE"],
    channelId
  );
}

export async function shouldScenarioOwnMessage(
  tenantId: string,
  channelId: string
): Promise<boolean> {
  return activeMenuScenarioExists(tenantId, ["ON_MESSAGE"], channelId);
}

// WAITING runs with resumeAt=null are paused on a Menu node waiting for the
// customer's choice (timer waits and deferred/suspended runs always carry a
// resumeAt timestamp).
export async function hasWaitingMenuRun(
  tenantId: string,
  conversationId: string
): Promise<boolean> {
  return withTenantContext(tenantId, async () => {
    const run = await prisma.scenarioRun.findFirst({
      where: { tenantId, conversationId, status: "WAITING", resumeAt: null },
      select: { id: true },
    });
    return !!run;
  });
}

// The inbound message was consumed by a Menu node; the scenario engine owns
// the reply even after the run has already moved from WAITING to RUNNING.
export async function isMenuSelectionMessage(
  tenantId: string,
  conversationId: string,
  messageId: string
): Promise<boolean> {
  return withTenantContext(tenantId, async () => {
    const run = await prisma.scenarioRun.findFirst({
      where: {
        tenantId,
        conversationId,
        context: { path: ["selected_option_message_id"], equals: messageId },
      },
      select: { id: true },
    });
    return !!run;
  });
}
