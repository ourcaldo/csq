# 15. Multiple Channels per Tenant (owner direction 2026-11-09)

Status: **SHIPPED 2026-11-18** - all five phases landed (owner "do it all",
2026-11-18). Execution plan: `docs/plans/2026-11-09-multi-channel-plan.md`.
The five open decisions were all confirmed as recommended: archive only,
app-level verify token + app secret with transition fallback, Graph API
verification on connect, label required on create, per-channel analytics
deferred.

## Decision

- A tenant (workspace) can hold **multiple WhatsApp channels**. A channel is
  one sending phone number: a Cloud API phone number ID or a paired Baileys
  number.
- A channel is **not** a tenant. Do not create a tenant per number. Separate
  tenants stay reserved for businesses or brands that must not share data.
- The plan's `channelLimit` counts **connected** channels and becomes a real
  dimension once this ships. Basic (1) means one active number; a higher plan
  means more.
- Multiple WABAs are allowed under the same tenant; `wabaId` is metadata for
  grouping and display, not a separate entity.

## Why

- Every mainstream CRM (HubSpot, Zendesk, Intercom, respond.io, WATI,
  Twilio) treats the phone number as a channel inside one workspace. Agents
  work one inbox and filter by channel. One workspace per number is the
  exception, used for legal or brand isolation.
- Meta's model supports it: a WABA exposes a list of phone numbers
  (`GET /<WABA_ID>/phone_numbers`), each with its own phone number ID,
  display number and quality rating.
- Current official docs: a new business portfolio starts capped at **two
  registered phone numbers**, then **20** after business verification or
  reaching the 2,000 messaging limit
  (https://developers.facebook.com/docs/whatsapp/cloud-api/phone-numbers/,
  fetched 2026-11-09). A plan may sell more than two, but Meta's cap binds
  first until the customer verifies.
- Without this feature, selling `channelLimit` above 1 is fiction: the
  product can hold one Cloud API number and one Baileys number, and the
  Saluran page manages one active connection.

## Current state (deep dive 2026-11-09)

Already multi-channel-ready:

- `Channel` rows are not unique per tenant. `Conversation` is unique per
  `(tenantId, channelId, customerPhone)`. `Contact` is unique per
  `(tenantId, phone)`, so a customer is one contact across channels.
- `Campaign.channelId` exists and the campaign UI already filters connected
  channels and has a "Saluran kirim" selector.
- The Cloud API webhook POST routes by `phone_number_id` to the exact
  channel, and rejects a POST that mixes numbers.
- Baileys sockets are a `Map<channelId, entry>`; leases are
  `baileys-socket:{channelId}`; `ChannelCommand` is per channel. The worker
  can own multiple sockets.
- Agent replies use the conversation's channel. Approval follow-ups resolve
  the conversation's channel. Scenarios send through the conversation's
  channel.
- Admin channel fleet already lists every channel row with per-channel
  reconnect/disconnect.
- Usage counts CONNECTED channels only.

Blockers:

1. `POST /api/dashboard/channels/connect` does `findFirst({ tenantId,
   provider })` and updates that row. It never creates a second channel for
   the same provider.
2. The Saluran page picks one `connected` channel and one row per provider;
   it has no list, no add, no per-channel actions.
3. Cloud API webhook verification uses a **per-channel** `verifyToken` in
   `config`, and disconnect rotates it. One Meta app has one callback URL and
   one verify token, so a second number cannot be verified reliably and a
   disconnect can break the others.
4. Channel identity lives in `config` JSON. There is no `label`, display
   number, external ID, or WABA ID column, so the UI cannot list or
   deduplicate channels without parsing secrets.
5. The inbox has `channelId` on the conversation type but never shows or
   filters by channel.
6. There is no archive. Hard delete would cascade conversations, messages
   and campaigns.
7. The admin fleet lacks label and number.
8. The campaign selector shows the provider only, not which number.

## Data model

Add to `Channel`:

| Column | Meaning | Notes |
|---|---|---|
| `label` | Owner-facing name ("Sales", "Support") | Required on create |
| `phoneNumber` | Display number, E.164 when known | Filled from Meta for Cloud API, from the paired JID for Baileys |
| `externalId` | Provider identity: phone number ID (Cloud API) or phone/JID (Baileys) | Unique per tenant and provider when not null |
| `wabaId` | Optional Cloud API WABA grouping | Metadata only |
| `archivedAt` | Soft archive timestamp | Hidden from lists, data retained |

- Unique index `(tenantId, provider, externalId)`. Postgres allows multiple
  NULLs, so a Baileys channel is valid before pairing.
- `config` keeps secrets only (`token`, `appSecret`, Baileys ToS flag).
  Identity moves to columns. The webhook verify token is NOT in `config` -
  it is `Tenant.webhookVerifyToken` (migration `20261124120000` strips any
  legacy per-channel copies).
- No hard delete. Archive is allowed only while the channel is DISCONNECTED.
  Conversations, messages, campaigns and invoices stay intact.
- Migration backfills `label` from the provider name, `externalId` from
  `config.phoneNumberId` for Cloud API, and leaves Baileys `externalId` null
  until the next pairing.

## Connect flow

- "Tambah saluran" opens a provider choice, then a form with a required
  label.
- Cloud API: phone number ID, access token, the tenant's Meta app secret
  (required - see the Webhook amendment; kept when left empty on reconfig),
  optional WABA ID. The verify token is not entered here: it comes from
  `Tenant.webhookVerifyToken` and is shown in the Saluran webhook panel. On
  submit, call the Graph API to verify the phone number ID and fetch the
  display number and WABA; reject a number already registered to another
  tenant.
- Baileys: label, ToS acknowledgement, QR. The phone number is discovered
  when the socket opens and written to `phoneNumber` and `externalId`.
- Channel limit check on connect: count CONNECTED channels; block when the
  plan limit is reached and the target is not already connected.
- Reconnect and edit are per channel. Archive only when disconnected.

## Webhook

- **AMENDED 2026-11-24 (owner decision, tenant-own-WABA model, revised same
  day):** each tenant brings their own Meta app/WABA. The verify token is
  PER TENANT and lives on the `Tenant` row (`Tenant.webhookVerifyToken`,
  minted at provisioning, unique) - never env, never per-channel config:
  - Minted by `createTenantWithOwner` at tenant creation, so the token exists
    before any channel does and the Saluran panel never shows an empty state.
    Backfilled for existing tenants by migration `20261124120000`.
  - Rotatable from the Saluran webhook panel (`POST .../channels/rotate-webhook-token`,
    gated on `saluran.ubah`, audited). Rotation is global for the tenant -
    Meta's webhook verification applies to the whole app, so all the
    tenant's numbers switch together. The tenant must re-save the token in
    their Meta App Dashboard afterwards.
  - The webhook GET handshake matches the presented token against
    `Tenant.webhookVerifyToken`.
  - `appSecret`: the tenant's own Meta app secret, required on connect,
    preserved on reconfig when left empty; HMAC verification uses it
    exclusively - **no env fallback** (a platform secret can never match
    another app's signature). Missing secret fails closed (401).
  - `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_APP_SECRET` env vars are REMOVED
    from the webhook path entirely (this supersedes the app-level paragraph
    below, which described the earlier platform-app topology).
- Disconnect no longer rotates the verify token.
- POST continues to route by `phone_number_id`; the unique index guarantees
  one channel per number. Unknown numbers still ACK and record a diagnostic.
- Signature verification: per-channel app secret only (see amendment).

## Runtime

- Sockets, leases, commands and LID mappings are already per channel. No
  schema change.
- Each Baileys socket costs memory and CPU. The worker must cap concurrent
  sockets per instance and log when the cap is hit; the plan limit is the
  commercial cap, the worker cap is the safety cap.
- Startup reconnect must iterate every non-archived Baileys channel, not
  assume one.

## Inbox

- Show the channel label as a badge in the conversation list and the chat
  header.
- Add a channel filter ("Semua saluran" plus each channel).
- The same customer on two numbers has two conversations (correct) and one
  contact (already true). Do not merge conversations.
- Assignment stays per conversation. The channel's default agent still
  applies when the conversation has no explicit agent.

## Campaigns and scenarios

- Campaigns are per channel already (`Campaign.channelId`). The selector
  must show label and number, not just the provider.
- In-flight campaign runs keep their channel; a campaign cannot switch
  channel mid-run.
- Scenarios use the conversation's channel. No change.

## Limits and Meta caps

- `channelLimit` counts CONNECTED channels across providers.
- Basic 1; a plan may set 2 or more.
- Meta's 2 to 20 registered-number cap is a platform limit. The connect
  flow must surface Meta's error, not fail silently.
- MAU and AI credits stay tenant-level and are not split per channel.

## Admin console

- Fleet table adds label, number and WABA (when set). Filters by tenant and
  status.
- Per-channel actions stay. The admin can see a tenant's full fleet without
  reading `config`.
- No admin create-on-behalf flow in this phase; the tenant owner connects.

## Security

- Channel responses expose label, display number, provider, status,
  external ID and WABA ID only. Tokens and app secrets never leave the
  server.
- The verify token and app secret are app-level env, not per-channel rows.
- Archive retains data; nothing cascades on archive.
- A phone number ID can belong to exactly one tenant. Cross-tenant
  duplicates are rejected on connect and by the unique index.

## Migration

- Add the columns and indexes; backfill existing rows.
- Existing single-channel tenants keep working: their one channel gets a
  label and, for Cloud API, an external ID.
- No conversation or message migration. Nothing is rewritten.

## Out of scope

One tenant per number, cross-channel conversation merge, per-channel
billing, channel-level analytics dashboards, number porting, Cloud API
Embedded Signup, multiple worker instances sharing sockets, and a separate
WABA entity beyond the `wabaId` metadata.

## Acceptance criteria

- A tenant on a 2-channel plan connects two Cloud API numbers; both show
  CONNECTED, and a third is blocked with a clear message.
- Inbound from number A creates a conversation on channel A; the reply goes
  out from A. Number B is independent.
- The same customer messaging A and B produces two conversations and one
  contact.
- Webhook verification succeeds with the app-level token for every number;
  disconnecting A does not break B.
- The inbox shows and filters by channel label.
- A campaign targets a chosen channel by label and number.
- Archiving a disconnected channel hides it, keeps its conversations, and
  frees a plan seat.
- Admin fleet shows label, number and WABA.
- Existing single-channel tenants see no change after migration.

## Decisions to confirm before execution

1. Archive vs hard delete: recommend archive only, with data retained.
2. App-level verify token and app secret: recommend yes, with a short
   transition fallback for the legacy per-channel token.
3. Graph API verification on connect: recommend yes, so a wrong number ID
   fails immediately.
4. Label required on create: recommend yes.
5. Per-channel analytics: defer.

## Amendment 2026-12-21: Embedded Signup (Tech Provider)

ATTCos now onboards tenant WABAs through Meta Embedded Signup (Facebook Login
for Business, v4) using the platform Meta app. The browser captures the
exchangeable code plus WABA and phone number IDs; the dashboard server
exchanges the code for the customer's business token, verifies the number
belongs to the WABA, subscribes the app to WABA webhooks, and registers the
phone number with an auto-generated 6-digit two-step PIN. The resulting channel
stores `embeddedSignup: true`, its business token, and `registrationPin`;
webhook HMAC for these
channels uses the platform `META_APP_SECRET` env on the API service, not a
per-channel secret. Manual credential paste was removed by the 2026-12-22
amendment below; Embedded Signup is the only Cloud API add flow.
`META_APP_ID` and `META_EMBEDDED_SIGNUP_CONFIG_ID` are passed to the Saluran
page via SSR.

## Amendment 2026-12-22: Embedded Signup flow hardening

The add-channel popup only chooses the channel type:
`WhatsApp Business API (Official)` or `WhatsApp Pribadi`. Selecting either
option navigates to a separate full page `/dashboard/saluran/baru` with the
channel sent in the Next data request payload (`channel=whatsapp` or
`channel=whatsapp-pribadi`), so the query does not appear in the browser URL. The
official flow mirrors Cekat.AI `/inboxes/new-inbox`: a full-page `Petunjuk`
layout with the WhatsApp icon, five illustrated steps, and no CTA button. The
Meta Embedded Signup popup opens automatically on arrival (SDK preloaded from
the Saluran add popup) and the Embedded Signup state machine
(`embedded-signup-flow.ts`) handles success and shows errors as a top flash
notification while the instruction page stays visible. The personal
flow renders the Baileys pairing page. Success offers `Atur Saluran`, which
navigates to `/dashboard/saluran?setup=<channelId>` and opens the existing
Pengaturan Saluran modal for label and agent edits.

Meta postMessage handling now uses an HTTPS `facebook.com` / `*.facebook.com`
origin check, accepts string or object payloads, and handles the documented
outcomes separately:
- `FINISH` with `waba_id`, `phone_number_id`, and the `FB.login` code proceeds.
- `FINISH` with assets but no code (popup closed on the final screen without
  clicking Finish) shows the missing-code retry state, not success or cancel.
- Missing `phone_number_id` shows the missing-phone state.
- `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` shows the unsupported business-app
  state with retry and close actions.
- `CANCEL` and `ERROR` show distinct error states.
- Code and session info may arrive in either order; duplicate events after
  processing are ignored, and retry starts a fresh attempt.

Manual credential add flow removed (owner decision 2026-12-22):
- The Saluran add popup no longer shows "Atur manual dengan kredensial
  sendiri", the manual credential form, Callback URL/Verify Token panel, or
  the rotate-webhook-token action.
- `POST /api/dashboard/channels/connect` requires `embeddedSignup` for
  `provider=CLOUD_API` and rejects a manual Cloud API connect request with
  "WhatsApp Business API hanya dapat dihubungkan melalui Embedded Signup."
- Existing legacy Cloud API channel rows remain readable and their stored
  config continues to work for webhook HMAC and outbound sends. Only adding
  new Cloud API channels is Embedded Signup-only.
- `CloudForm`/`EMPTY_CLOUD` types, `CopyField`, `rotate-webhook-token.ts`, and
  the SSR `webhookUrl`/`verifyToken` props were removed.

Backend reliability:
- `ApiResponse.error.details` carries optional `{ stage, retryable }` metadata.
  Embedded Signup stages are `token_exchange`, `phone_lookup`,
  `webhook_subscribe`, `phone_register`, and `channel_save`.
- `onboardEmbeddedSignup` retries transient 5xx, 429, and network failures up
  to 3 attempts for post-exchange calls only. Token exchange is never retried.
- Embedded Signup connect checks the phone number before calling Meta: an
  already-connected same-tenant Embedded Signup channel returns success
  idempotently (lost-response retry), a same-tenant duplicate returns a
  workspace-specific message, and a cross-tenant duplicate returns the
  existing workspace-other message.
- `ConnectResult` includes safe summary fields (`label`, `phoneNumber`,
  `wabaId`, `externalId`, `agentId`) for the success screen. No secrets leave
  the server.
- Self-checks: `npm run check:embedded-signup` and
  `npm run check:embedded-signup-flow`.
