# 36. Scenario Channel Scope (2027-01-02)

Owner request: a scenario must be able to run on one selected WhatsApp
channel, not automatically on every channel in the tenant.

## 36.1 Model

`Scenario.channelId` is an optional FK to `Channel` (`ON DELETE SET NULL`):

- `NULL`: scenario applies to every channel in the tenant (backward-compatible
  default for existing scenarios).
- Set: only conversations on that channel can start the scenario.

The builder has a `Saluran Aktif` selector with `Semua saluran` plus every
non-archived channel in the tenant. The scenario list shows the selected
channel.

## 36.2 Enforcement

- Event triggers (`ON_NEW_CONVERSATION`, `ON_MESSAGE`, `ON_PURCHASE`,
  `ON_TAG_ADDED`, `ON_HANDOFF`): after resolving the conversation, skip the
  scenario when `scenario.channelId` does not match the conversation channel.
- Scheduler triggers (`ON_SCHEDULE`, `ON_NO_REPLY`): the conversation scan is
  filtered to `scenario.channelId` when set.
- Menu ownership suppression (`shouldScenarioOwnNewConversation` /
  `shouldScenarioOwnMessage`) only considers scenarios whose channel scope
  includes the inbound channel.
- `ON_MESSAGE` rearm gate still runs after the channel check.

## 36.3 API/UI

- `POST /api/dashboard/scenarios` and `PUT /api/dashboard/scenarios/[id]` accept
  `channelId: uuid | null` and verify the channel belongs to the tenant.
- `GET /api/dashboard/scenarios/channels` returns non-secret channel options
  (`id`, `label`, `phoneNumber`, `provider`, `status`) gated by
  `skenario.lihat`, so scenario editors do not need channel-management
  permission.
