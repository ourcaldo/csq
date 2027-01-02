import { z } from "zod";

// Scenario graph types + Zod schemas. The source of truth for the visual
// drag-and-drop builder, the API boundary, and the execution engine. Every
// graph that enters the system (API POST/PUT, runtime load) is parsed with
// these schemas - no `as` narrowing, no trusting raw JSON.
//
// Node set (v2): trigger, send, wait, condition, tag, end, ai, setStage,
// assign, email. Fire-and-forget: the scenario injects outbound messages at
// trigger times and never owns the conversation; the AI agent handles any
// customer reply as normal.

// ─────────────────────────── Enums ───────────────────────────

export const triggerTypeSchema = z.enum([
  "ON_NEW_CONVERSATION",
  "ON_MESSAGE",
  "ON_PURCHASE",
  "ON_TAG_ADDED",
  "ON_SCHEDULE",
  "ON_NO_REPLY",
  "ON_HANDOFF",
]);
export type ScenarioTriggerType = z.infer<typeof triggerTypeSchema>;

export const scenarioStatusSchema = z.enum(["DRAFT", "ACTIVE", "PAUSED"]);
export type ScenarioStatus = z.infer<typeof scenarioStatusSchema>;

export const runStatusSchema = z.enum([
  "RUNNING",
  "WAITING",
  "COMPLETED",
  "FAILED",
]);
export type ScenarioRunStatus = z.infer<typeof runStatusSchema>;

export const conditionOperatorSchema = z.enum([
  "equals",
  "not_equals",
  "contains",
  "greater_than",
  "less_than",
  "is_set",
  "is_not_set",
]);
export type ConditionOperator = z.infer<typeof conditionOperatorSchema>;

// ─────────────────────────── Node data ───────────────────────────

// HH:MM (24h) schedule time for ON_SCHEDULE.
export const scheduleTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Gunakan format HH:MM (24 jam).");
export type ScheduleTime = z.infer<typeof scheduleTimeSchema>;

// Weekday selection for ON_SCHEDULE: 0 = Sunday … 6 = Saturday. An empty/absent
// array means every day.
export const scheduleDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .max(7)
  .optional();
export type ScheduleDays = z.infer<typeof scheduleDaysSchema>;

// Minutes of customer silence (after our last outbound message) before an
// ON_NO_REPLY run starts. 1 minute … 30 days.
export const noReplyAfterMinutesSchema = z.number().int().min(1).max(30 * 24 * 60);
// ON_MESSAGE re-arm window: after a run, the same scenario stays quiet for this
// conversation until the window passes or the conversation is solved.
export const rearmAfterMinutesSchema = z.number().int().min(1).max(30 * 24 * 60);

// Trigger node (exactly one per graph, the start). triggerType drives which
// event starts a run; per-type extra fields are enforced in
// validateScenarioGraph (not the schema) so the object union stays clean:
// ON_TAG_ADDED → tagName, ON_SCHEDULE → scheduleTime, ON_NO_REPLY →
// noReplyAfterMinutes.
export const triggerNodeDataSchema = z.object({
  triggerType: triggerTypeSchema,
  tagName: z.string().min(1).optional(),
  scheduleTime: scheduleTimeSchema.optional(),
  scheduleDays: scheduleDaysSchema,
  noReplyAfterMinutes: noReplyAfterMinutesSchema.optional(),
  rearmAfterMinutes: rearmAfterMinutesSchema.optional(),
});

// Send a WhatsApp message (free text + {{variable}} interpolation). On Cloud
// API the runtime enforces the 24h customer-service window; out-of-window
// sends are skipped + audited, never silently dropped or sent into a reject.
// `to` (owner request 2026-11-18): optional destination override. Empty/absent
// = the conversation's customer (unchanged). A phone number or a {{tag}} that
// resolves to one sends there instead - normalized 08xx -> 628xx, a
// conversation is find-or-created for the destination, and the 24h window is
// checked against the destination's thread.
export const sendNodeDataSchema = z.object({
  body: z.string().min(1).max(4096),
  to: z.string().max(120).optional(),
});

// Pause the run until resumeAt = now + durationMs. Persisted (not an in-memory
// timer) so process restarts/deployments don't lose it; node-cron resumes.
export const waitNodeDataSchema = z.object({
  durationMs: z.number().int().positive().max(30 * 24 * 60 * 60 * 1000),
});

// The only branching point. Two outgoing edges: sourceHandle "true" / "false".
// `field` resolves from the run context (order_total, customer_name, a tag…).
export const conditionNodeDataSchema = z.object({
  field: z.string().min(1),
  operator: conditionOperatorSchema,
  value: z.string(),
});

// Send an interactive list message (Cloud API) and wait for the customer's
// choice. Each option maps to an outgoing edge whose sourceHandle equals the
// option id; Baileys receives the same choices as numbered text.
export const menuOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(24),
});
export type MenuOption = z.infer<typeof menuOptionSchema>;

export const menuNodeDataSchema = z.object({
  body: z.string().min(1).max(1024),
  buttonLabel: z.string().min(1).max(20).default("Pilih"),
  options: z.array(menuOptionSchema).min(1).max(10),
});

// Add a tag to the conversation (auto-creates the Tag row for the tenant).
export const tagNodeDataSchema = z.object({
  tagName: z.string().min(1),
});

export const endNodeDataSchema = z.object({});

// AI-generated WhatsApp message. The prompt is interpolated with the run
// context, the tenant's text LLM (services/llm.ts) generates the body, and it
// is sent through the same window-checked path as a Send node. When the LLM is
// not configured or generation fails, the send is skipped + audited (never a
// silent drop, never a run failure).
export const aiNodeDataSchema = z.object({
  prompt: z.string().min(1).max(2000),
});

// Move the conversation's deal to a pipeline stage. The stage is resolved by
// name within the tenant's pipeline at runtime (same resolution as the
// deal.setStage agent tool). Reuses setConversationStage, which records deal
// history + its own audit row.
export const setStageNodeDataSchema = z.object({
  stageName: z.string().min(1).max(100),
});

// Assign the conversation to a human team member; the AI agent stands down
// (the same assignedAgentId XOR assigneeUserId invariant as the inbox).
// `userName` is a display-only label captured at config time so the node card
// can render a name instead of a UUID; the engine resolves `userId` fresh at
// runtime and skips + audits if the member no longer exists.
export const assignNodeDataSchema = z.object({
  userId: z.string().min(1),
  userName: z.string().max(100).optional(),
});

// Send an email to the conversation's customer (Contact.email) through the
// tenant's own delivery integration (Settings → Email: SMTP or Resend - see
// lib/email-config.ts / services/email.ts). Skipped + audited when the contact
// has no email on file or the owner has not configured the integration - email
// is a secondary channel, never a run failure.
export const emailNodeDataSchema = z.object({
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
});

// ─────────────────────────── Graph ───────────────────────────

const positionSchema = z.object({
  x: z.number(),
  y: z.number(),
});

export const scenarioNodeSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1),
    type: z.literal("trigger"),
    position: positionSchema,
    data: triggerNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("send"),
    position: positionSchema,
    data: sendNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("wait"),
    position: positionSchema,
    data: waitNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("menu"),
    position: positionSchema,
    data: menuNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("condition"),
    position: positionSchema,
    data: conditionNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("tag"),
    position: positionSchema,
    data: tagNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("end"),
    position: positionSchema,
    data: endNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("ai"),
    position: positionSchema,
    data: aiNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("setStage"),
    position: positionSchema,
    data: setStageNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("assign"),
    position: positionSchema,
    data: assignNodeDataSchema,
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("email"),
    position: positionSchema,
    data: emailNodeDataSchema,
  }),
]);
export type ScenarioNode = z.infer<typeof scenarioNodeSchema>;

export const scenarioEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  // Condition nodes branch on sourceHandle "true" / "false"; Menu nodes branch
  // on the option id. Other nodes have a single outgoing edge with no handle.
  sourceHandle: z.string().min(1).max(64).optional(),
});
export type ScenarioEdge = z.infer<typeof scenarioEdgeSchema>;

export const scenarioGraphSchema = z.object({
  nodes: z.array(scenarioNodeSchema).max(200),
  edges: z.array(scenarioEdgeSchema).max(400),
});
export type ScenarioGraph = z.infer<typeof scenarioGraphSchema>;

// ─────────────────────────── Trigger config (Scenario column) ───────────────────────────
// Stored separately on the Scenario row so the engine can find active scenarios
// for an event without parsing the JSON graph (indexed triggerType column).
// Mirrors the trigger node's per-type fields: ON_TAG_ADDED → tagName,
// ON_SCHEDULE → scheduleTime/scheduleDays (+ optional tagName target filter),
// ON_NO_REPLY → noReplyAfterMinutes.
export const triggerConfigSchema = z.object({
  tagName: z.string().min(1).optional(),
  scheduleTime: scheduleTimeSchema.optional(),
  scheduleDays: scheduleDaysSchema,
  noReplyAfterMinutes: noReplyAfterMinutesSchema.optional(),
  rearmAfterMinutes: rearmAfterMinutesSchema.optional(),
});
export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

// ─────────────────────────── Run context ───────────────────────────
// The variable payload the trigger event injects; `{{variable}}` in Send node
// bodies resolves against this. Values are primitives only - never objects -
// so interpolation can't leak structured data or injection payloads.
export const runContextSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()])
);
export type RunContext = z.infer<typeof runContextSchema>;

// ─────────────────────────── Client-facing shape ───────────────────────────
// Prisma serializes DateTime → ISO string and enums → string. This mirrors the
// JSON the browser receives (see src/types/dashboard.ts for the convention).
export type Scenario = {
  id: string;
  tenantId: string;
  channelId: string | null;
  name: string;
  description: string | null;
  status: ScenarioStatus;
  triggerType: ScenarioTriggerType;
  triggerConfig: TriggerConfig;
  graph: ScenarioGraph;
  version: number;
  createdAt: string;
  updatedAt: string;
};
