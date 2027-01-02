# Scenario Interactive Menu Audit (2026-12-31)

Scope: full PRD set (`docs/prd/*.md`, 29 files) plus the WhatsApp provider,
Cloud API webhook, Baileys ingest, scenario schema/engine/validator/builder,
agent loop, events, RLS, plan/credit gates, and existing self-checks.

## Findings before this change

1. Cloud API provider had no interactive list send. Outbound was text, image,
   document, and body-only template. Template button components were explicitly
   out of scope in PRD 26.
2. Inbound Cloud API parsing only handled text/image/video/document. Meta
   `interactive.list_reply`, `interactive.button_reply`, and template `button`
   replies were dropped as unsupported/other. The webhook did not forward any
   interactive payload to ingest.
3. Baileys `extractContent` dropped `listResponseMessage`,
   `buttonsResponseMessage`, and `templateButtonReplyMessage`.
4. Scenario schema had trigger/send/wait/condition/tag/end/ai/setStage/assign/
   email. No menu/choice node, no per-option branch handles, no event-driven
   resume. `WAITING` was timer-only.
5. Scenario engine could assign a conversation to a specific tenant user via
   `assign`, but there was no way to capture a customer choice and branch to it.
6. Agent loop could reply in parallel with a scenario opening message. Nothing
   suppressed AI while a menu was waiting.
7. No durable selected-choice context was stored in the run.

## Implemented

- `sendOptions` provider method in both providers: Cloud API interactive list
  (`type: "interactive"`, list rows) and Baileys numbered-text fallback.
- Cloud API webhook parsing of list/button/template replies into
  `interactive: { id, title }`; Baileys parsing of list/button/template reply
  messages. Both now forward `interactive` to ingest.
- `conversationInbound` event emitted for every non-duplicate inbound.
- New scenario `menu` node: body, button label, 1-10 options, per-option
  outgoing edge handles, 24h window check, outbound Message + audit, wait
  state `WAITING` with `resumeAt = null`.
- Event-driven resume in scenario engine: matches waiting menu by conversation,
  stores `selected_option_id`, `selected_option_title`,
  `selected_option_message_id` in run context, advances to the matching branch.
- AI suppression while a menu is waiting, on the menu selection message itself,
  and on the first inbound when an active `ON_NEW_CONVERSATION` scenario has a
  Menu node.
- Scenario validator rejects duplicate option ids, missing option branches, and
  unknown handles. 24h window warnings include Menu nodes.
- Builder UI: palette entry, canvas node with per-option handles, menu editor,
  auto-connect to the next free option handle.
- Self-check `npm run check:scenario-menu` covers reply parsing, option matching,
  graph validation, missing branch rejection, and option limits.
- PRD 35 records the product decision.

## Remaining risks / deliberately out of scope

- Out-of-window menus still require approved Meta templates with button
  components. That template-component feature is not built; the runtime skips
  and audits closed-window menu sends.
- Baileys menus are numbered text, not interactive UI. A plain text reply that
  happens to match an option id/label/number can be consumed as a choice.
- Choice payload id is not persisted as a Message column; the visible title is
  stored on the Message and the selected id/title is stored in the scenario run
  context. Campaigns and `/api/v1/messages` remain unchanged.
- Menu assignment uses the existing scenario `assign` node, which does not check
  per-channel staff access grants; existing assignment behavior is unchanged.
- ON_HANDOFF scenarios can fire after a menu assign, same as any other assign
  path; dedup is per conversation + assignee.
- Menu nodes are billed as one scenario module under existing PRD 14 rules.
- No live authenticated UI click-through was performed in this audit; build,
  typecheck, lint, self-check, and live health checks are the verification.
- 2027-01-02 follow-up: live test found that `ON_NEW_CONVERSATION` does not
  fire on an existing customer thread. Added `ON_MESSAGE` trigger for every
  normal customer text message (skips interactive replies, waiting-menu
  selections, and human-assigned conversations) and a matching enum migration.
- 2027-01-02 follow-up 2: added `rearmAfterMinutes` (default 1440) for
  `ON_MESSAGE`, manual/auto-close solved timestamps, and the trigger editor
  field. A scenario now waits for the re-arm window per conversation unless the
  conversation was solved after the last run.
