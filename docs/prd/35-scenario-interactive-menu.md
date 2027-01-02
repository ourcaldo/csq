# 35. Scenario Interactive Menu (2026-12-31)

Owner request 2026-12-31: WABA Official must be able to send an opening
message with choices, let the customer pick one, and route the conversation
to the right human agent. This is implemented as a Scenario module, not as
free-form AI behavior.

## 35.1 Menu node

New scenario node type `menu` ("Kirim Pilihan"):

- `body`: opening message, max 1024 chars, supports `{{variable}}`
  interpolation.
- `buttonLabel`: list button label, max 20 chars, default `Pilih`.
- `options`: 1-10 choices, each `{ id, label }`. `label` max 24 chars, `id`
  is a stable internal payload (not user-visible).
- Each option has its own outgoing edge whose `sourceHandle` equals the
  option id. The graph is invalid unless every option has exactly one branch.
- The node sends a Cloud API interactive list message inside the 24h
  customer-service window, records the outbound Message and audit row, and
  then pauses the run as `WAITING` with `resumeAt = null` until the customer
  chooses.
- Baileys has no interactive list API: the same choices are rendered as a
  numbered text message. The engine accepts the number, option id, or label
  as the choice.

## 35.2 Choice resume

- Cloud API webhook parses `interactive.list_reply`, `interactive.button_reply`,
  and template `button` replies into `interactive: { id, title }`. The message
  body stores the visible title and kind `text`.
- `ingestInboundMessage` emits `conversationInbound` after every non-duplicate
  inbound. The scenario engine matches the waiting Menu run for that
  conversation, resolves the option by payload id (or number/label for
  Baileys), stores `selected_option_id`, `selected_option_title`, and
  `selected_option_message_id` in the run context, and advances down the
  matching branch edge.
- Mismatched replies are left to the normal agent path when no waiting Menu
  matches. While a Menu run is waiting, the AI stands down so it cannot answer
  in parallel.
- When an active `ON_NEW_CONVERSATION` scenario contains a Menu node, the
  first inbound is owned by the scenario and the parallel AI auto-reply is
  skipped.
- Choice waits older than 7 days are failed by the scheduler cleanup.

## 35.2a Trigger Pesan masuk (`ON_MESSAGE`)

`ON_NEW_CONVERSATION` only fires on the first inbound of a brand-new
conversation, so an existing customer thread never starts a menu scenario.
`ON_MESSAGE` ("Pesan masuk") fires on every normal customer text message,
including existing conversations. It skips interactive replies, messages
consumed by a waiting Menu, and conversations already assigned to a human.
An active Menu scenario on `ON_MESSAGE` also suppresses the parallel AI reply
for that inbound.

`ON_MESSAGE` has a per-trigger `rearmAfterMinutes` setting (default 1440 = 24
hours). After a run, the same scenario does not start again for that
conversation while the window is active, unless the conversation was solved
after the last run (manual RESOLVED status or auto-close). A run older than the
window also re-arms. The setting lives in `triggerConfig.rearmAfterMinutes` and
in the trigger node data; no new table is needed.

## 35.3 Routing

The existing `assign` node is reused for routing. Each menu branch can point
to an `assign` node with a specific tenant user id; the node resolves the
user at runtime, assigns the conversation, stands the AI down, and writes the
existing audit row. No new assignment mechanism was added.

## 35.4 Limits and safety

- Interactive list messages are Cloud API only and only inside the 24h
  customer-service window. Outside the window the send is skipped and audited
  as `scenario.send_skipped_window`. Approved Meta templates with button
  components remain out of scope until a separate template-component feature
  is built.
- Menu sends and each executed node follow existing scenario plan/credit
  rules. Trigger and End remain free; Menu is one `SCENARIO_MODULE` charge.
- All scenario reads/writes stay inside the tenant RLS context. Choice ids
  are untrusted wire data and are matched only against the server-stored
  option ids; they never grant permissions or roles.
- Choice payloads are not stored as a new Message column; the event carries
  the id for routing, the run context stores the selected id/title for audit
  and branch decisions, and the Message body stores the visible title.
- Campaigns, `/api/v1/messages`, dashboard reply composer, and template
  button components are intentionally unchanged.
