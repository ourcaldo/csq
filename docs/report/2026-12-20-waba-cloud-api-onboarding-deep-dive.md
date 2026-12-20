# WABA (WhatsApp Cloud API) Onboarding Deep Dive (2026-12-20)

Owner request 2026-12-20: deep dive into the flow when a tenant adds a WABA
(Official / WhatsApp Cloud API) account. Three parallel explorations
(backend flow, dashboard UI, gaps/security) with the top claims re-verified
in source by the main agent. Static audit on branch `monorepo`.

## The flow as it exists today

1. **Tenant opens Saluran > Tambah Saluran**, picks "WhatsApp Business API"
   (tagged "Direkomendasikan"). Step 2 is one form: Label, Agent
   (optional), Phone Number ID, Permanent Access Token, App Secret. Button
   "Verifikasi & Sambungkan".
2. **`POST /api/dashboard/channels/connect`** (`apps/dashboard/src/pages/api/dashboard/channels/connect.ts`):
   - permission `saluran.tambah` / `saluran.ubah`, channelLimit check,
     tenant-scoped agent binding;
   - validates `cloudApiConfigSchema` (`types/whatsapp.ts`: phoneNumberId,
     token, appSecret, optional businessAccountId);
   - **one Meta call**: `GET graph.facebook.com/v25.0/{phoneNumberId}?fields=display_phone_number,quality_rating`
     with the pasted token (15s timeout). Non-2xx surfaces Meta's error body;
   - cross-tenant duplicate check on `(provider, externalId)`; writes Channel
     CONNECTED with `externalId = phoneNumberId`, `phoneNumber =
     display_phone_number`, `wabaId = null`, `config = {token, appSecret, ...}`.
3. **Webhook setup is manual.** A "Webhook Meta" panel on the Saluran page
   shows Callback URL (`{API_URL}/api/webhooks/whatsapp`) and the tenant's
   `Tenant.webhookVerifyToken` (minted at provisioning, rotatable, audited).
   The owner pastes both into their own Meta App Dashboard > WhatsApp >
   Configuration and clicks Verify and Save.
4. **Inbound**: `apps/api/src/pages/api/webhooks/whatsapp.ts` - GET
   handshake matches `hub.verify_token` against `Tenant.webhookVerifyToken`;
   POST verifies `X-Hub-Signature-256` with the channel's `config.appSecret`
   (raw body, timing-safe, fail-closed), resolves the channel by
   `phone_number_id`, ACKs 200 before ingest, dedups by `(tenantId, waMessageId)`,
   stores message + media, fires the agent.
5. **Outbound**: `CloudApiProvider` (`packages/core/src/services/whatsapp.ts`)
   sends text/image/document/template via `POST /v25.0/{phoneNumberId}/messages`;
   the worker outbox drain (`lib/outbox.ts`) claims QUEUED rows and marks
   SENT/FAILED. The 24h window is enforced in callers (agent outbox, human
   reply, campaigns, scenarios) with skip + audit; template sends bypass it.
6. **Test send**: "Kirim Test" enqueues a TEST OutboundMessage.
   **Disconnect** flips status DISCONNECTED (Cloud API only, no Meta call);
   **delete** requires DISCONNECTED and cascades; **reconfigure** reuses
   connect with channelId.

## What is already solid

- Per-tenant verify token and per-channel app secret (no global env Meta
  creds); GET handshake and POST HMAC are correct, fail-closed,
  timing-safe; secrets never returned by channel list APIs or admin.
- ACK-before-ingest with 200-always and idempotent dedup (industry standard).
- Graph version pinned v25.0 (two sites); 24h window enforced consistently
  in three places with audit; template bypass deliberate.
- Cross-tenant duplicate phone number blocked by DB partial unique index.
- Embedded Signup is explicitly out of scope in PRD 15 (manual token paste
  is the chosen UX).

## Findings, ranked (all verified or directly quoted from source)

### HIGH

- **H1. Delivery/error status callbacks are dropped.** `parseCloudApiInbound`
  reads only `value.messages`; `value.statuses` (sent/delivered/read/failed,
  error codes 131026/131047/131049) is ignored. No delivery receipts, no
  invalid-number feedback for campaigns, no alert when sends start failing.
- **H2. Templates with variables cannot be sent.** `sendTemplateSchema` has
  only `to`, `templateName`, `languageCode` - no `components`; Meta rejects
  parameterized templates with 132000, stored raw with no classification.
  META-template campaigns only work for zero-parameter templates.
- **H3. A channel can look CONNECTED with a dead token forever.** Token is
  validated once at connect; no `debug_token` expiry check, no health tick;
  `quality_rating` is fetched then discarded; the form says "Permanent
  Access Token" but a 24h temporary token passes connect and dies silently
  a day later (sends fail into `OutboundMessage.error`).
- **H4. App Secret is never verified at connect.** Only non-empty is
  checked; a wrong secret is accepted and every inbound POST silently fails
  HMAC (diag ring buffer exists at `/api/dashboard/webhook-diag` but no UI
  page fetches it). "Connected, inbound dead" with zero signal.
- **H5. `subscribed_apps` is never called or instructed.** Grep confirms
  zero references. The panel says paste URL + Verify Token, but Meta
  delivers nothing until the app is subscribed to the WABA (and the
  `messages` field). Connect + test send work; inbound never arrives;
  nothing surfaces the cause. This is the main "connected but silent"
  failure and the strongest argument for Embedded Signup or a precise
  checklist.
- **H6. Cloud API channelLimit is still check-then-create.** The Baileys
  arm got an atomic gate (2026-12-14); Cloud API connect counts CONNECTED
  then creates, and the losing race surfaces a raw Prisma P2002 as 500.

### MEDIUM

- **M1. Re-adding your own archived number is blocked with the wrong
  message** ("terdaftar di workspace lain"): the dupe check ignores
  `archivedAt` while the global unique index includes archived rows. The
  only workaround (hard delete) destroys conversation history.
- **M2. Secrets at rest are plaintext** in `Channel.config` JSON (token,
  appSecret). App-layer RLS protects; a DB dump/backup exposes live Meta
  credentials. No encryption helper exists anywhere in the repo.
- **M3. `webhookVerifyToken` is shipped to any `saluran.lihat` holder**
  via SSR props; rotation is owner-gated (`saluran.ubah`) but viewing the
  handshake secret is not.
- **M4. No quality/health surfacing**: `quality_rating`, verified name,
  messaging tier never stored or shown; no periodic token probe.
- **M5. Silent-drop diagnostics are invisible to tenants**: signature
  mismatches, unknown phone numbers, missing secret only land in an
  in-memory ring buffer lost on redeploy, no UI, no notification.
- **M6. Disconnected Cloud API channels still ingest** inbound into the DB
  (agent stands down silently). Suspended-tenant ingest is deliberate
  (PRD SEC-4); the disconnected case is undocumented and surprising.
- **M7. Outbox has zero retry and no error classification**: a transient
  Meta 5xx/timeout fails a send forever; Meta error codes stored raw, never
  mapped (131047, 131026, 132000, 190).
- **M8. No send timeout**: the four Cloud API send fetches have no
  `AbortSignal`; a hung Meta call pins an outbox slot until the 5-min reaper
  (possible duplicate on manual resend).
- **M9. Inbound media ceiling 10 MB** (Meta allows up to 100 MB for
  documents); non-image media never downloaded; oversize degrades to
  placeholder with no notice.
- **M10. Template CRUD has no Meta validation/sync**: free-text template
  names accepted; failure only appears at send time.

### LOW / UI half-wired

- **Edit modal contradiction**: hint says "Kosongkan jika tidak ingin
  mengubah token" but `cloudApiConfigSchema` requires `token.min(1)`, so a
  label-only edit always fails validation.
- **`wabaId` never populated** (`verifyPhoneNumberId` returns null; the
  column and admin fleet "WABA" are blank); `businessAccountId` has no
  input in the form yet is sent as undefined.
- **Admin Reconnect/Disconnect buttons are Baileys-only** but render for
  Cloud API rows; admin "disconnect" marks its command DONE without
  changing Channel.status.
- **"Tautkan Ulang" opens the Baileys QR modal** for disconnected Cloud
  API channels.
- **Mojibake in test-send body** (`channels/test.ts` ~line 45).
- **Onboarding copy gaps**: no mention of system-user vs temporary token,
  `subscribed_apps` / subscribing the `messages` field, app Live mode vs
  test number, business verification, or the 24h window/template rule; no
  link to Meta docs anywhere.

## Recommended fix order

1. **H5 + L11**: add the missing Meta-side checklist to the Webhook panel
   (subscribe app to WABA, subscribe `messages` field, system-user token,
   Live mode) and/or call `POST /{waba-id}/subscribed_apps` at connect when
   the token has `whatsapp_business_management`; surface
   `/api/dashboard/webhook-diag` on the Saluran page plus a "last inbound
   at" per channel.
2. **H1**: ingest `value.statuses` - store delivery status on Message /
   CampaignMessage, map error codes, surface failed sends.
3. **H3 + H4**: validate at connect with `debug_token` (checks token
   validity, expiry, scopes; also validates the app secret) and read
   `wabaId` + `quality_rating` from the phone-number lookup; store them;
   warn on expiring tokens; show quality on the card.
4. **H2**: add `components` to `sendTemplateSchema` and the provider
   (campaigns + template sends); classify 132000.
5. **M7 + M8**: send timeout (`AbortSignal.timeout(15_000)`) and error
   classification (permanent 4xx/auth/window vs transient 5xx/network with
   limited backoff).
6. **H6 + M1**: wrap Cloud API connect in the same advisory-lock pattern as
   staff invites; let a tenant re-add its own archived number.
7. **M2 + M3**: encrypt `config.token`/`appSecret` at rest (env-key
   AES-GCM) or document acceptance; gate the verify-token panel on
   `saluran.ubah`.
8. **M6**: decide whether DISCONNECTED Cloud API channels should keep
   ingesting; if not, reject/ignore inbound for disconnected channels.
9. UI cleanups: edit-modal token keep semantics, wabaId/businessAccountId
   wiring, provider-gated admin buttons, "Tautkan Ulang" only for Baileys,
   mojibake fix, onboarding copy.

## Open decisions for the owner

1. Manual Meta setup (checklist + diagnostics) or re-open Embedded Signup
   (Facebook Login for Business) as a scoped feature? Manual paste is fine
   for technical tenants; Embedded Signup is the only realistic path for
   UMKM owners.
2. Keep tenant-own-WABA (each tenant their own Meta app, current design)
   or platform WABA with Tech Provider onboarding? Affects H4/H5 fixes.
3. At-rest encryption for Meta tokens: implement now or accept the risk.
