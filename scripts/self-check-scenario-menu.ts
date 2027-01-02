import assert from "assert";
import { parseCloudApiInbound } from "../packages/core/src/services/whatsapp";
import {
  scenarioGraphSchema,
  triggerConfigSchema,
} from "../packages/core/src/types/scenario";
import { sendOptionsSchema } from "../packages/core/src/types/whatsapp";
import { validateScenarioGraph } from "../packages/core/src/lib/scenario-validate";
import {
  formatMenuBody,
  matchMenuOption,
  solvedAtFromSettings,
} from "../packages/core/src/lib/scenario-interactive";

// Scenario Menu node self-check. No DB or network:
//   npx tsx scripts/self-check-scenario-menu.ts

function wrap(type: string, extra: Record<string, unknown>) {
  return parseCloudApiInbound({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "e1",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "123" },
              contacts: [{ wa_id: "628111", profile: { name: "Test" } }],
              messages: [
                {
                  type,
                  id: "wamid.X",
                  from: "628111",
                  timestamp: "1730000000",
                  ...extra,
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

const listReply = wrap("interactive", {
  interactive: {
    type: "list_reply",
    list_reply: { id: "offline_pare", title: "Program Offline Pare" },
  },
})[0];
assert.ok(listReply, "list reply parsed");
assert.strictEqual(listReply.kind, "text");
assert.strictEqual(listReply.body, "Program Offline Pare");
assert.deepStrictEqual(listReply.interactive, {
  id: "offline_pare",
  title: "Program Offline Pare",
});

const buttonReply = wrap("interactive", {
  interactive: {
    type: "button_reply",
    button_reply: { id: "online", title: "Program Online" },
  },
})[0];
assert.ok(buttonReply?.interactive, "button reply interactive id");
assert.strictEqual(buttonReply.interactive.id, "online");

const templateReply = wrap("button", {
  button: { text: "Scholarship", payload: "scholarship" },
})[0];
assert.ok(templateReply?.interactive, "template button reply parsed");
assert.strictEqual(templateReply.interactive.id, "scholarship");
assert.strictEqual(templateReply.kind, "text");

const options = [
  { id: "offline_pare", label: "Program Offline Pare" },
  { id: "online", label: "Program Online" },
];
assert.strictEqual(
  matchMenuOption(options, { body: "Program Offline Pare" })?.id,
  "offline_pare"
);
assert.strictEqual(matchMenuOption(options, { body: "2" })?.id, "online");
assert.strictEqual(
  matchMenuOption(options, {
    body: "Program Online",
    interactive: { id: "online", title: "Program Online" },
  })?.id,
  "online"
);
assert.ok(formatMenuBody("Pilih program", options).includes("1. Program Offline Pare"));

const graph = {
  nodes: [
    {
      id: "trigger-1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "ON_NEW_CONVERSATION" },
    },
    {
      id: "menu-1",
      type: "menu",
      position: { x: 200, y: 0 },
      data: {
        body: "Pilih program",
        buttonLabel: "Pilih",
        options,
      },
    },
    { id: "end-pare", type: "end", position: { x: 500, y: -80 }, data: {} },
    { id: "end-online", type: "end", position: { x: 500, y: 80 }, data: {} },
  ],
  edges: [
    { id: "e1", source: "trigger-1", target: "menu-1" },
    { id: "e2", source: "menu-1", target: "end-pare", sourceHandle: "offline_pare" },
    { id: "e3", source: "menu-1", target: "end-online", sourceHandle: "online" },
  ],
};
const parsedGraph = scenarioGraphSchema.safeParse(graph);
assert.ok(parsedGraph.success, "menu graph schema parses");
assert.deepStrictEqual(
  validateScenarioGraph(parsedGraph.data, { cloudApi: true }).errors,
  []
);

const missingBranch = {
  ...graph,
  edges: graph.edges.filter((e) => e.id !== "e3"),
};
const missingParsed = scenarioGraphSchema.safeParse(missingBranch);
assert.ok(missingParsed.success);
assert.ok(
  validateScenarioGraph(missingParsed.data, { cloudApi: true }).errors.some((e) =>
    e.includes("online")
  ),
  "missing option branch is rejected"
);

const messageTriggerGraph = scenarioGraphSchema.safeParse({
  ...graph,
  nodes: graph.nodes.map((n) =>
    n.id === "trigger-1"
      ? { ...n, data: { triggerType: "ON_MESSAGE" } }
      : n
  ),
});
assert.ok(messageTriggerGraph.success, "ON_MESSAGE trigger schema parses");
assert.ok(
  triggerConfigSchema.safeParse({ rearmAfterMinutes: 1440 }).success,
  "rearmAfterMinutes trigger config parses"
);
assert.strictEqual(
  solvedAtFromSettings({ solvedAt: "2027-01-02T00:00:00.000Z" })?.toISOString(),
  "2027-01-02T00:00:00.000Z"
);
assert.strictEqual(solvedAtFromSettings({}), null);

assert.ok(
  sendOptionsSchema.safeParse({
    to: "628111",
    body: "Pilih",
    buttonLabel: "Pilih",
    options,
  }).success
);
assert.ok(
  !sendOptionsSchema.safeParse({
    to: "628111",
    body: "Pilih",
    buttonLabel: "Pilih",
    options: Array.from({ length: 11 }, (_, i) => ({ id: `o${i}`, label: "x" })),
  }).success,
  "more than 10 options rejected"
);

console.log("all scenario menu checks passed");
