# Changelogs

Version format: `XX.YY.ZZ` - YY (minor) and ZZ (patch) stay within 0-10; XX (major) may grow beyond. Minor = new feature/behavior change, patch = fix, major = breaking change (schema, API contract, env vars).

## 5.1.0 - 2026-11-18 (branch `monorepo`)

Security audit remediation (audit run-1, docs/audit/run-1/): all 16 confirmed findings fixed, HIGH to LOW, plus both needs-validation leads closed with the recommended fixes.

- HIGH media SSRF (apiv1.messages.media-ssrf): new shared `packages/core/src/lib/ssrf-guard.ts` (`assertPublicHttpHost` + `safeFetch` with manual per-hop redirect re-validation). `/api/v1/messages` fetchMedia now pins http(s), rejects loopback/private/link-local/metadata after DNS resolution on every redirect hop, enforces the inbox document mime allow-list, and returns a generic error (no upstream status echo). Public `/api/media/[id]` adds `nosniff` + `Content-Disposition: attachment` for non-image assets (stored-content-injection).
- HIGH deleted-admin session (admin-delete-no-session-revocation): `requireAdmin` re-checks the AdminUser row per request - a deleted operator's cookie dies immediately.
- MED audit-log cascade (admin-delete-cascades-audit-log): `AdminActionLog.adminId` nullable + `SetNull` FK + new `adminEmail` snapshot column (migration `20261118200000_audit_log_retention`, applied to the clone); all 20 audit call sites write the snapshot; the audit listing falls back to it.
- MED order.create scope (order.create.unscoped-customer-phone): the create handler now runs `resolveScopedPhone` - a model-supplied phone differing from the conversation's customer is denied and audited; the Order row always carries the server-resolved identity. HTTP gateway path (no conversation) unchanged.
- MED Sheets OAuth state (sheets-oauth-callback-state-not-validated): the callback now requires `state === session tenant` before exchanging the code, and the placeholder DataSource is find-or-create (no row-per-GET).
- MED XFF rate-limit bypass: new `packages/core/src/lib/client-ip.ts` (trust order: X-Real-IP, then the LAST X-Forwarded-For hop, else "unknown" shared bucket); token/refresh/webhook limiters switched; webhook GET verification now rate-limited too (30/min); rate-limit map evicts expired/oldest instead of clear-all.
- MED refresh rotation race: revocation is a conditional `updateMany(revokedAt: null)` + count check - one presentation mints, replays (concurrent or sequential) 401.
- MED approval resolution race: approve claims atomically (conditional `updateMany` PENDING->APPROVED + count check) BEFORE the handler, reverting to PENDING on failure; reject uses the same conditional claim.
- MED scenario live-graph PUT: PUT rejects ACTIVE scenarios (pause first, mirroring campaigns) and runs `validateScenarioGraph` on every graph-bearing edit.
- MED profile-name prompt injection: windowContext sanitizes the stored name (control chars stripped, 80-char cap) before prompt assembly; `contactSchema.profile.name` and `messageSchema` fields get max bounds; Baileys pushName capped at ingest; scenario node errors normalize to a closed message set before persisting to STAFF-readable rows.
- MED SMTP SSRF probe: `assertPublicSmtpHost` (DNS-resolve, reject internal ranges) at settings save; test-send returns a generic error; raw transport errors no longer reach tenant-visible rows.
- MED CSV formula injection: contacts export `esc()` prefixes `= + - @ \t \r` leading values with a single quote (OWASP pattern).
- LOW webhook-diag cross-tenant leak: diag records carry `tenantId` (stamped where the channel is resolved); the BFF filters by session tenant - UNKNOWN_PHONE_ID (unattributable) excluded from tenant views.
- LOW excel preview gate: OWNER-only + explicit 10MB byte cap before parsing.
- LOW staff seat-limit bypass: invite creation counts pending unexpired invites; accept re-checks staffLimit before creating the user.
- Leads: global partial unique index `(provider, externalId) WHERE externalId IS NOT NULL` (migration `20261118210000_channel_externalid_global`, applied to the clone; clone verified duplicate-free first) + webhook channel lookup switched to the identity column with deterministic order; `source.search` wrapped in `tenantRaw` (RLS context set on the raw connection - the documented raw-SQL contract).
- Hardening from the report: JWT verify pins `algorithms: ["HS256"]`; pre-existing captioned-image classification self-check failure fixed (caption counts as text even without a media id); new `scripts/self-check-ssrf-guard.ts`.

## 5.0.0 - 2026-11-18 (branch `monorepo`)

Multiple channels per tenant (PRD 15, owner "do it all" 2026-11-18). A tenant holds several WhatsApp numbers; a channel is one sending number, never a tenant.

- Schema: `Channel` gains `label`, `phoneNumber`, `externalId`, `wabaId`, `archivedAt` + unique `(tenantId, provider, externalId)` (multi-NULL allows Baileys pre-pairing). Migration `20261118160000_multi_channel_identity` backfills labels and Cloud API external IDs. Identity lives in columns; `config` keeps secrets only.
- Connect flow rewritten: each connect creates a NEW channel (no more one-per-provider upsert); reconfigure is per channel (`channelId` in the body). Label required. Cloud API verifies the phone number ID against the Graph API on connect (wrong ID fails immediately, Meta's error surfaced) and rejects a number already registered to another tenant. Plan limit counts CONNECTED channels.
- Archive (new `POST /api/dashboard/channels/archive`): DISCONNECTED-only soft archive; hides the channel, keeps all conversations/messages/campaigns, frees a plan seat. No hard delete exists.
- Webhook verification moved to app level: `WHATSAPP_VERIFY_TOKEN` on the api service verifies every number with one token; the legacy per-channel token is accepted as a transition fallback (one release). Disconnect no longer rotates any token. Signature checks use `WHATSAPP_APP_SECRET` with the per-channel override kept.
- Saluran page rebuilt as a channel list: one card per channel (label, number, status, per-channel Edit/Putuskan/Arsipkan/Test), add flow per provider. Baileys writes the paired number to the row when the socket opens.
- Inbox: conversations carry channel label + number; the row badge shows the channel label; the filter toolbar gains a "Semua saluran" channel filter; the chat header shows the channel and its number.
- Campaigns: the "Saluran kirim" selector shows label + number per channel.
- Admin fleet: label, number, WABA and archive state columns; archived rows dimmed.
- Worker: per-instance Baileys socket cap (`BAILEYS_MAX_SOCKETS`, default 5) with a log line when hit; boot reconnect and heartbeat skip archived channels.

## 4.12.0 - 2026-11-18 (branch `monorepo`)

Contacts page: add, import, export (owner request 2026-11-18).

- Tambah Kontak (OWNER): manual single contact - phone (normalized 08xx -> 628xx, same rule as leads), name, email, notes, categories, tags. Duplicate phone is rejected.
- Impor Kontak (OWNER): bulk import from Excel/CSV (same base64 transport and 10k-row cap as the product import). Columns matched by header (nomor/phone/no hp required; nama/name, email, catatan/notes optional). Invalid and duplicate rows (in-file or already in the DB) are skipped and reported - partial success by design. Imported contacts get source "Import Kontak".
- Ekspor (all roles): CSV download of all tenant contacts with name, phone, email, notes, categories, tags, created date.

## 4.11.0 - 2026-11-18 (branch `monorepo`)

Document sends end to end (owner request 2026-11-18, PRD 24 amendment). Images already worked; documents now ride the same paths.

- API `POST /api/v1/messages`: new `media.kind` (`image` default, `document` new) and `media.filename` (required for documents, max 120 chars, no path separators). Document URLs (pdf, doc/docx, xls/xlsx, ppt/pptx, txt) are fetched and stored like images, then sent as a WhatsApp document message with the filename on the customer's bubble.
- Inbox composer: the paperclip now opens a file picker (images and documents) and sends through the new `POST /api/dashboard/inbox/conversations/[id]/media` route (raw bytes, filename on the query, draft as caption). Document bubbles render as a file card with a download link.
- Providers: `sendDocument` added to the WhatsAppProvider interface - Cloud API sends `type: "document"` with `link`/`filename`/`caption`; Baileys sends `{ document, mimetype, fileName, caption }` in-process.
- Worker outbox routes on the stored asset's mime: image/* -> image message, anything else -> document message (needs the new `OutboundMessage.filename` column).
- Migration `20261118140000_outbound_filename` (`OutboundMessage.filename`, `Message.filename`).

## 4.10.1 - 2026-11-18 (branch `monorepo`)

Remove reply-as-takeover (owner correction 2026-11-18: the 2026-11-10 rule was recorded as an owner decision in error; the owner never asked for it).

- A human reply from the chat panel no longer reassigns the conversation to the replier. Assignment changes only through the explicit "Ambil alih / Lepas" actions (PRD 03 15.8 amendment 2026-11-18). Consequence: on an AI-owned conversation, the AI keeps auto-answering after a human reply unless the human takes over explicitly.
- ON_HANDOFF now fires only on the AI handoff tool, the assignment picker, and the AI-failure escalation (PRD 26 updated).
- Staff KPI FIRST_RESPONSE measurement is unchanged (it keys on the human reply itself, not assignment; PRD 17 note added).

## 4.10.0 - 2026-11-18 (branch `monorepo`)

Scenario module additions + inbox template picker (owner request 2026-11-18, PRD 26).

- New scenario trigger `ON_HANDOFF` (Dialihkan ke agen manusia): fires when a chat is transferred to a human - via the AI handoff tool, the dashboard assignment picker, the reply-as-takeover, or the AI-failure escalation. Assigning back to the AI never fires. The worker now registers the scenario engine, so event-bus triggers emitted on Baileys-side code actually fire there (previously silently lost).
- Kirim Pesan node: new optional Tujuan (`to`) field. Empty = conversation customer (unchanged); a phone number (or a `{{tag}}` resolving to one) sends there instead - normalized, destination conversation find-or-created on the same channel, 24h window checked against the destination thread, message recorded on the destination thread.
- Inbox chat panel Template dialog: now a dropdown of the tenant's saved templates (Template Pesan page). ATTCos templates send their body as a normal reply (24h window applies); META templates keep the out-of-window approved-template path. Previously the operator had to hand-type a Meta-approved template name.
- Migration `20261118100000_scenario_handoff_trigger` (enum value only).

## 4.9.1 - 2026-11-18 (branch `monorepo`)

Inbox list buttons (owner request 2026-11-18): the two dead buttons next to "Percakapan" now work.

- The Faders (filter) button toggles the status/tag filter bar, which now starts hidden; it shows an active (green) state while on and the bar gained a Reset button.
- The Plus button opens "Mulai Percakapan Baru": enter a phone (08xx normalized) and an optional name, the conversation is created (or the existing one reused) and opened immediately. New BFF `POST /api/dashboard/inbox/conversations`, reusing the inbound find-or-create path; a note in the dialog warns about the Cloud API 24h window for new outbound replies.

## 4.9.0 - 2026-11-17 (branch `monorepo`)

Pipeline management API (PRD 25, owner request 2026-11-17): tenant systems can manage the sales pipeline over `/api/v1`.

- `GET /api/v1/pipeline/stages` - the tenant's stages (id, name, kind, order) so callers discover valid stage names.
- `GET /api/v1/pipeline/deals` - the board, paged: stage, value, contact (with `source`), assignee, tags. Filters: stage name, assignee UUID, tag name, chat-activity range.
- `PATCH /api/v1/pipeline/deals/{conversationId}` - move stage (case-insensitive name; terminal Menang/Kalah locked) and/or set value, with an optional `reason` recorded in the stage history. Same core functions and audit trail as the dashboard drawer.
- `POST /api/v1/pipeline/deals` - create a lead, same as Tambah Lead: phone normalized (08xx to 628xx), existing conversation reused, stage defaults to Baru.
- All four: API key or user JWT, service tokens rejected, 60/min per credential, gated on the tenant's `pipeline` plan feature (`403 FEATURE_DISABLED`).
- Docs: "Managing the pipeline" guide (with the placement-test flow: send with `source`, then PATCH the stage), generated reference carries the four endpoints.
- `createLead` accepts an optional `createdByUserId` (API-key callers have no user).

## 4.8.0 - 2026-11-16 (branch `monorepo`)

Lead source (owner case 2026-11-16: placement-test leads appeared in the Pipeline with no origin).

- `Contact.source` (migration `20261116160000_contact_source`) records where a lead came from. The Pipeline card shows it next to the contact name and the drawer has a "Sumber Lead" row.
- Card values render only when set: an unset deal no longer shows "Rp 0" (owner report 2026-11-16).
- `POST /api/v1/messages` accepts an optional `source` (max 80), e.g. `"Placement Test"`. An explicit source always updates the contact; without one, a first contact falls back to the API key's name, then `"API"`; an existing organic lead keeps its origin. Manual leads (Tambah Lead) get `"Input Manual"`.
- Existing API-created contacts were backfilled to `"API"` on the clone, and the one API conversation missing its pipeline deal (created before the 4.6.3 deploy) got one.
- Docs: the sending-messages guide and the generated reference carry `source`; PRD 24 and PRD 03 amended.

## 4.7.1 - 2026-11-16 (branch `monorepo`)

Pipeline board cleanup (owner request 2026-11-16).

- Removed the "Potensi Nilai Pipeline" header pill and the per-stage "Total: Rp" line from the board.
- The per-deal estimated value stays (card, drawer, Tambah Lead); the deals endpoint no longer computes the per-stage value aggregate.

## 4.7.0 - 2026-11-16 (branch `monorepo`)

Pipeline management revamp (owner request 2026-11-16, reference `docs/assets/attcos_pipeline_management_revamp.html`).

- **Deal value:** `Deal.value` (whole rupiah, migration `20261116100000_deal_value`) - shown on cards, per-stage totals, and the board header ("Potensi Nilai Pipeline"). Editable from the drawer; audited as `deal.value_change`.
- **Rich cards:** phone + unread badge, contact name, last-message snippet, last activity, first tag, value, PIC.
- **Slide-over drawer** replaces the detail dialog: stage selector, editable value, last-message preview, quick reply (same send path as the inbox), contact info, owner-only contact note (save on blur), Buka Kontak / Buka Chat.
- **Tambah Lead:** phone + optional name + initial stage + value; 08xx normalizes to 628xx; an existing number updates its deal instead of duplicating. New `POST /api/dashboard/pipeline/deals`; the PATCH now accepts `value` as well as `stage`.
- Filters now apply the date range immediately (previously only assignee/tag triggered a reload), plus a Reset button and toast feedback.

## 4.6.3 - 2026-11-16 (branch `monorepo`)

Pipeline coverage for outbound-only conversations (owner report 2026-11-16: an API send delivered the WhatsApp message but nothing appeared in the Pipeline).

- **Cause:** the Pipeline board renders `Deal` rows, and a Deal was created only when the AI called `deal.setStage` or a human moved a card. A conversation created by `POST /api/v1/messages` (or a campaign) has no AI turn, so it never got a deal.
- **Fix:** `findOrCreateConversation` now places every newly created conversation on the pipeline's first OPENING stage (`ensureInitialDeal`, reason `conversation.created`), for all entry paths: inbound, API send, campaign, dashboard reply. Idempotent (same-stage moves are no-ops) and guarded - a pipeline failure logs and never blocks ingest or send.
- Existing conversations without a deal were backfilled to their pipeline's OPENING stage on the clone.

## 4.6.2 - 2026-11-16 (branch `monorepo`)

AI stopped answering customer messages that needed a tool (owner report 2026-11-16: two messages left unanswered, then auto-escalated after 11 retries).

- **Root cause:** Gemini 3's OpenAI-compatible endpoint omits `content` on a tool-call message (the key is absent, not null) and attaches the required thought signature to the first tool call in `extra_content`. The response schema required `content`, so every tool-using turn failed the parse, retried 11 times, and handed the conversation to staff.
- **Fix:** `content` is nullish in the response schema and the runtime echoes the assistant message back with `content: null`; `extra_content` (the thought signature) is preserved on tool calls and echoed unchanged - without it the follow-up request is rejected with `400 INVALID_ARGUMENT`.
- A shape mismatch now logs a bounded raw response sample (`[llm-runtime] unexpected chat completion shape`) so a future provider change is diagnosable from the worker log.
- New `npm run check:llm` self-check pins both response shapes.

## 4.6.1 - 2026-11-15 (branch `monorepo`)

Inbox sender labels (owner request 2026-11-15).

- **Origin labels on outbound bubbles:** AI (AGENT), **API** (new `MessageSenderType.API`, migration `20261115150000` - PRD 24 sends no longer look like unnamed human replies), Skenario (SCENARIO), Kampanye (CAMPAIGN). The conversation-list preview gained the matching "API: " prefix.
- **Staff name labels:** a human reply shows its author's name as a bubble label only to OTHER staff - the viewer's own messages carry no name label (compare `senderUserId` with the session user; the optimistic reply bubble carries the session user id for the same rule).
- API sends now also mark the customer message as answered (drain answered-check includes API), and the read-receipt logic counts an API send as an answer.

## 4.6.0 - 2026-11-15 (branch `monorepo`)

Outbound messaging API (PRD 24, owner decision 2026-11-15). Minor: new endpoint + schema column; no breaking change.

- **`POST /api/v1/messages`:** tenants can now send WhatsApp messages from their own systems - text, image, or image with caption - through the channel named by `channelId` (REQUIRED, owner decision 2026-11-15: multiple channels per tenant are coming, so the sender is always explicit; the dashboard Saluran page shows the ID with a copy button). Auth: tenant API key or user access JWT (service tokens rejected); 60/min per credential. Behavior mirrors a CRM dashboard reply: media is fetched (HTTPS image, max 10 MB) and stored before sending, the conversation is ensured (RESOLVED reopens), the Cloud API 24h window is enforced (422 WINDOW_CLOSED outside it), the send rides the worker outbox, the message is recorded OUTBOUND in the inbox thread (senderType HUMAN; senderUserId only for user JWTs; kind MEDIA + mediaId for images) and audited as `api.message_send`. Decision: API sends do NOT take the conversation over - the AI keeps owning it (dashboard replies still take over).
- **Outbox media support:** `OutboundMessage.mediaId` (migration `20261115120000`); the worker drains image sends via `provider.sendImage` (caption = body). `publicMediaUrl` extracted to `lib/media-url.ts` (shared by campaigns and the outbox).
- **Docs:** generated reference page for the endpoint + a "Sending messages" guide with the three request shapes, the 24h rule, and the takeover semantics.

## 4.5.0 - 2026-11-15 (branch `monorepo`)

Standalone API documentation site. Minor: new app; the API contract moved to core (no API change).

- **apps/docs (`@attcos/docs`) - Mintlify-style documentation (PRD 08 addendum 2026-11-15):** a separate Next app built to become docs.domain.com - top bar with Cmd/Ctrl+K search, left sidebar with section groups and method chips, content column with eyebrow/title/copy-page, right "On this page" TOC with scroll-spy, mobile drawer. Hand-written guides (Introduction, Quickstart, API keys, User sessions, Errors & limits) plus a per-endpoint API reference generated from the SAME contract the api service serves at `/api/v1/openapi` - page, JSON, and routes cannot drift. Deployed as the `csq-docs` Render service.
- **API contract moved to `packages/core`:** `lib/api-contract.ts` + `lib/openapi-doc.ts`, with stable per-operation slugs (docs URLs never change when paths change). Both apps/api and apps/docs build the spec locally - no network dependency; apps/api no longer needs zod-to-json-schema directly. The old `/documentation` page on the api service was removed; the tenant Settings link now uses `DOCS_URL` (defaults to the csq-docs service).

## 4.4.0 - 2026-11-15 (branch `monorepo`)

The product API becomes usable by tenants. Minor: new UI + public docs, no schema change (all backend pieces shipped in 4.0.0).

- **Tenant API-keys UI (PRD 03 amendment 2026-11-15):** the Settings page gained a Kunci API section (OWNER-only) - the tenant-side UI for the Phase-7 mint routes: create a named key (plaintext displayed exactly once with a copy button and a hide action; only the sha256 hash is stored), list keys (prefix, created, last used, active/revoked), and soft revoke with confirmation. Links to the API documentation.
- **Public API documentation (PRD 08 amendment 2026-11-15):** `/documentation` on the API service - a server-rendered, self-styled, human-readable page built from the same generated OpenAPI document as `/api/v1/openapi`, so the page and the spec cannot drift. Includes a getting-started auth section (where to mint a key, Bearer usage, first curl), endpoints grouped by tag with method badges, parameters, and request/response schemas. Public, English, no external assets.

## 4.3.0 - 2026-11-13 (branch `monorepo`)

Guardrail layer on the testing stack. Minor: new agent-turn behavior, no schema change.

- **Guardrail layer (PRD 03 amendment 2026-11-13):** every agent turn is now judged by Google's Decisions API (`gemini-decision-1`) on both sides, authenticated with the same `LLM_API_KEY` (no new secret, no new vendor, same Google bill; ~$0.0001 per message for both checks). Pre-turn: the customer message is triaged for store-related intent and injection attempts, with a bounded tenant descriptor (store name + 20 product names) in the state; in enforce mode an off-topic or injection message gets a canned decline with no LLM turn and no credit charge. Post-turn: the reply is checked for grounding in the turn's own tool results, store-scope drift, and internal/model-name leakage; a flagged reply gets one corrective retry, then a confirm-with-owner fallback. The layer is fail-open (a guard outage never blocks or mutes the agent) and runs in `GUARD_MODE` = off / shadow (default, log-only with `guard.pre_block` and `guard.post_flag` audit actions) / enforce. Thresholds were tuned on a 25-case live Indonesian pilot (on-topic 0.96-0.99 vs off-topic 0.01-0.02, injection 0.99, fabricated prices 0.013, model-name leak 0.95) and are asserted by `npm run check:guardrail`. Hard security stays in the Tool Gateway; this layer is judgment only.
- **Admin console Guardrail page (PRD 13 amendment 2026-11-13):** Operasi > Guardrail - the shadow-mode tuning view over the guard flag rows: verdict badge (rejected / would-reject / flagged / retried), guard mode, raw probabilities, type (pre/post) and date filters, cross-tenant, with the full verdict JSON expandable per row.
- **Operations page refocus (PRD 13 amendment 2026-11-13, owner request):** Operasional is now a system-health page - live reachability and latency for every service (dashboard, API, worker) plus the database and the worker runtime heartbeat, and the AI reply-time SLA (avg and p95 seconds from last inbound to agent reply, newest 500 replies per window, 24h and 7d). Outbox stats, failed-message retry, and system locks stay; the ChannelCommand list and Sheets-sync sections were removed (machinery unchanged, targets overridable via SYSTEM_HEALTH_TARGETS).
- **Console language + health grid (PRD 13 amendment 2026-11-13, owner direction):** the whole admin console UI is English - every page, dialog, button, empty state, and API error message surfaced in the console. Indonesian remains only for tenant-facing surfaces (the tenant app; welcome and password-reset emails to tenant users, which stay Indonesian by design). The Operations health panel became a tile grid (per-service tiles with status pill and latency) instead of the table the owner rejected.

## 4.2.1 - 2026-11-13 (branch `monorepo`)

- **Vision fix, captioned photos:** both providers classify a captioned photo as kind TEXT (the caption is the body; the bytes still land in MediaAsset), so the drain's vision gate keyed on kind MEDIA never attached the image - the agent answered the caption without ever seeing the photo. The gate now keys on the stored asset (mediaId), attaching the image for text- and media-kind triggers alike; captioned videos/documents keep their text-only turn on the caption, and plain non-image media keeps the courtesy skip.

## 4.2.0 - 2026-11-12 (branch `monorepo`)

LLM provider + agent vision on the testing stack. Minor: new agent capability, no schema change.

- **Gemini API as the LLM provider (owner decision 2026-11-12):** the OpenAI-compatible runtime now points at Google's OpenAI-compat endpoint - env-only (LLM_BASE_URL/LLM_API_KEY/LLM_CHAT_MODEL on csq-worker + csq-dashboard + csq-api), zero code change, live-verified against our exact `/v1/chat/completions` URL shape including tool calling. Chat model `gemini-3.8-flash` (2.5-flash is retired for new accounts), embeddings `gemini-embedding-001` at 1024 dims; the 5 clone knowledge embeddings were re-embedded and search-verified (0.84 similarity on a test query). Billing: startup credits burn before the AI Studio prepay balance while it stays positive.
- **Agent vision (PRD 03 amendment 2026-11-12):** an inbound customer photo (caption or not) now drives a real agent turn with the image attached (OpenAI `image_url` format) - the model sees and answers about the photo instead of the canned "belum bisa membuka foto" reply. Only the triggering photo rides along; replayed history stays text-only (bounded prompt). Non-image media (video/audio/document) keeps the debounced courtesy reply, whose text no longer claims photos can't be opened. Drain scan skips non-image media without burning a turn, so a burst of videos cannot starve an older unanswered text. `npm run check:vision` asserts the vision gate helpers.
- **Identity guardrail (owner request 2026-11-12):** the system prompt forbids the agent from ever naming its model/AI/technology (Gemini, Google AI, GPT, ChatGPT, dsb.) to customers - including under pressure, persuasion, or role-play - it identifies only as the store's CS assistant.

## 4.1.0 - 2026-11-10 (branch `monorepo`)

Post-4.0.0 work on the testing stack. Minor: new features and behavior changes, one schema addition (PRD 17 KPI tables).

- **WhatsApp/Baileys remediation:** Baileys 6.7.24 -> 7.0.0-rc14 (tsx-compatible ESM graph; `"type": "module"` on root, `@attcos/core`, `@attcos/worker`), fixing the LID "Menunggu pesan ini" placeholder bug (outbound sessions bound to the LID, WhiskeySockets #1701/#1744/#1964) and the 405 handshake rejection from the stale WA Web version tuple (#2370/#2376) - socket creation now resolves the current upstream version at connect with a package-default fallback, and `connect.ts` surfaces the worker's real error instead of "Worker tidak merespons". One-time Signal session reset (migration `20261110160000`), conversation identity made canonical per customer across LID/phone (`20261110150000`), inbound/outbound media download + render, and newest-slice messages endpoint.
- **Agent resilience (owner request):** an AI error is never answered with a canned apology - the turn retries up to 10 times with capped exponential backoff (turn lease renewed between attempts), then hands the conversation to staff with an internal note carrying the reason (`conversation.agent_error_handoff` audit).
- **Inbox fixes:** customer bubble avatar shows the stable name initial (was: first letter of each message), optimistic send (no 1-2s composer freeze), silent SSE refreshes (no skeleton flash or scroll yank), and the unread badge now clears on reply and on live arrivals while the chat is open (was: stuck at the last-open watermark). Private notes show author + timestamp, and the right panel gained a notes list (preview 5, expand toggle). `Message` type gains `senderUserName`.
- **Reply-as-takeover (PRD 03 amendment 2026-11-10):** a customer-facing human reply from the inbox reassigns the conversation to the replier and the AI stands down - previously the AI kept auto-answering while a human handled the chat. Private notes do not take over.
- **Auto session close (PRD 03 amendment 2026-11-11):** the session-close trigger was rebuilt to the owner's spec - close when the agent's reply is the last message and the customer stays silent past a tenant-configured window (15-1440 min, default 60, default OFF; Settings page section, OWNER-only). The close sends the session_end goodbye, marks the session closed, and sets the conversation RESOLVED; the next inbound reopens it (RESOLVED -> OPEN) and starts a fresh history window. An unanswered customer message never auto-closes (the old code did exactly and only that - removed). Human-owned chats stay excluded; the scheduler only scans tenants with the setting enabled (JSON path filter).
- **Customer-scoped agent memory (PRD 03 amendment 2026-11-11):** memories now belong to one customer - `customerPhone` stamped server-side from the conversation at create time, `memory.search` filtered to the current customer, HIGH-importance prompt injection scoped per customer, and the Memori page shows the customer column. Business facts belong to the knowledge base, not memory. The unique key widens to (tenant, agent, customer, key); the one unscoped test row was wiped (migration `20261111100000`).
- **Admin tenant actions (PRD 13 amendment 2026-11-11):** per-user password reset from the tenant detail page (new credentials emailed through the same provider chain when available, audit-logged) and tenant deletion - channels are asked to disconnect first (bounded wait), the tenant row is removed and every table cascades; the UI requires typing the tenant name, and the admin audit keeps a pre-delete snapshot of the tenant's counts.
- **Platform SMTP + email precedence (PRD 13 amendment):** the admin console gained an Email page configuring the platform SMTP (masked GET/PUT/DELETE, audit-logged, stored on the BillingSetting singleton, migration `20261110200000`). Resolution order for every send: the tenant's own provider first, the platform SMTP as fallback - wired through `resolveEmailProvider` in staff invites, scenario Email nodes, and the tenant test-send. The tenant Settings page now shows a hint when the fallback is active, and `platformConfigured` rides on the settings API.
- **Staff KPI (PRD 17, new):** OWNER-defined KPIs per staff member and tenant-wide - Pesanan dibuat (tenant), Deal menang, Respons chat (measurement-only: SLA minutes in, percentage of incoming chats answered in time derived automatically, no numeric target - owner direction: numeric targets only for orders/deals), and Chat direspons (unique conversations answered, not raw messages) - over Jakarta-calendar day/week/2-week/month periods. Three apply-to modes: whole tenant, one member, or every member at once (a batch of per-person KPIs); the report filters by staff name. New `KpiTarget`/`KpiSnapshot` tables (RLS day one, migration `20261110190000`), live current-period report plus closed-period snapshot history (worker closes periods daily at 00:10 Jakarta + boot catch-up, idempotent, 12-period backfill, targets denormalized so history is never rewritten), OWNER-only `/dashboard/kpi` page with management UI, cap of 5 active KPIs per holder, DEALS_WON gated on the pipeline plan feature. `npm run check:kpi` asserts the period math.

## 4.0.0 - 2026-11-08 (branch `monorepo`)

Monorepo Phase 1 (PRD 23B.0; plan: `docs/plans/2026-11-08-monorepo-migration-plan.md`). Major: the repository layout changes and the Render build/start commands change at merge time.

- **Workspace skeleton:** npm workspaces (`apps/*`, `packages/*`); the Next.js app moved unchanged into `apps/dashboard/` via `git mv` (history preserved); the root manifest carries proxy scripts (dev/build/start/lint -> apps/dashboard), `engines`, and a root `prisma.schema` key pointing at the app schema so the current Render commands keep working through the transition.
- **App manifest:** renamed `@attcos/dashboard`, version 4.0.0, adds `db:deploy` (prisma migrate deploy); repo-wide tools (`check:encoding`, `db:migration-checksums`) moved to the root manifest.
- **Path updates:** the encoding guard and migration checksums scan `apps/dashboard/...`; self-check imports point at `../apps/dashboard/src/...`; a root `tsconfig.json` (extends the app's, `@/*` -> `apps/dashboard/src/*`) keeps tsx alias resolution for the self-check scripts; the Dockerfile is rebuilt for the workspace layout (standalone server at `apps/dashboard/server.js`); setup-vps and README path fixes.
- **Render cutover (manual, with the merge):** Build `npm ci && npm run build`, Start `npm run start`.
- **packages/core (Phase 2):** Prisma schema/migrations/seed, `lib`, `services`, `tools`, and `types` moved to `packages/core` (package `@attcos/core`, exports `./src/*`); all 652 moved-code imports rewritten from `@/lib|services|tools|types` to `@attcos/core/...` (the app keeps only browser-local `lib/api-client`, `lib/utils`, `lib/tag-color`, and the ambient `types/next-auth.d.ts`); dependency manifests split (core carries the server/domain deps, the app keeps UI deps plus its direct zod/@prisma/client/next-auth imports); `next.config` adds `transpilePackages: ["@attcos/core"]`; a root tsconfig path maps `@attcos/core/*` for the root self-check scripts. Core never imports from an app; the boundary is grep-verified.
- **apps/worker (Phase 6, PRD 23C):** the channel runtime left the dashboard process - a new `apps/worker` service owns the WhatsApp sockets, all cron ticks, and drains a new `OutboundMessage` outbox; connect/QR/disconnect became `ChannelCommand` rows (the worker streams the rotating QR into the command result). Dashboard is now UI + BFF: no scheduler boot, no sockets - its deploys can never restart a live session, and the worker's SIGTERM hands the session over without a QR re-scan. Services: `csq-dashboard` (UI+BFF) + `csq-worker` (runtime), both on the clone database.
- **apps/api (Phase 7, PRD 23C):** the product API is its own deployable - the Tool Gateway HTTP surface, the Meta webhook, and media serving moved out of the dashboard into `apps/api` (https://csq-api.onrender.com). New `/api/v1` token realm: service tokens (env) for platform-internal callers plus tenant `ApiKey` rows (sha256-hashed, mint-once-plaintext, soft revoke) for programmatic access; request IDs, webhook rate limiting, an OpenAPI scaffold, and dashboard BFF routes to mint/list/revoke keys. Webhook and media URLs now point at the api service (`API_URL`). Acceptance verified live: token-authenticated `/api/v1/tools` returns the registry (200 + X-Request-Id), no token gets 401.
- **Mobile auth realm (Phase 8, PRD 23C):** `/api/v1/auth/token` exchanges email + password for a 15-minute HS256 access JWT plus a 30-day rotated refresh token (`RefreshToken` table, sha256-hashed, jose); refresh rotation always revokes the presented token (replay = 401), logout revokes idempotently; login is timing-equalized and rate-limited (5/min/IP). User JWTs now drive `/api/v1/tools` alongside tenant API keys. `apps/admin`: PRD + plan landed (PRD file 13 + `docs/plans/2026-11-08-admin-console-plan.md`); execution on owner go. Monetization staged per the owner's decision: Plan model + manual assignment + usage metering (AI replies + outbound messages vs plan limits) in console v1; quota enforcement at the first real customer; payment processing only when manual invoicing hurts.
- **Admin console (PRD 13, Phases 0-5):** `@attcos/ui` extracted (Phase 0, the design-system layer: 11 shadcn primitives, Seo, cn, shared Tailwind preset + theme variables); `apps/admin` built on the shared package with its own `AdminUser` auth realm (Phase 1, migration + CLI bootstrap + 8-menu shell); tenant lifecycle with the suspension enforcement matrix in core (Phase 2: login blocked, sessions locked, agent stands down, inbound keeps ingesting); channel fleet + operations (Phase 3: reconnect/disconnect reuses ChannelCommand, outbox retry, SystemLock view); audit + API keys + operator management (Phase 4); Plan model + usage metering (Phase 5: monthly aggregation from existing Message rows, over-limit flags, manual assignment). Services: `csq-dashboard` + `csq-worker` + `csq-api` + `csq-admin`, all on the clone database. The admin BFF routes are complete; UI pages are placeholder stubs that wire to the data next.
- **Standardization pass:** the last build warning is gone (templates `useMemo`), inbox conversation rows are memoized with a content comparator (survives the 8s poll's fresh references), and `scripts/smoke-test.ts` runs a 13-check end-to-end suite against the deployed stack - real NextAuth login, session-gated routes, unauthenticated rejections, and the full auth-realm lifecycle (exchange, JWT call, rotation + replay rejection, logout revocation). All 13 pass live.
- **apps/web (Phase 3):** the public landing (hero, calculator, FAQ) moved out of the dashboard app into its own Pages Router app `@attcos/web` with its own styles, public assets, seo/cn helpers, robots.txt and sitemap; it imports nothing from `@attcos/core`. The dashboard's root `/` now redirects to `/dashboard`, and its globals.css lost the landing-only styles. apps/web builds standalone but is NOT deployed yet - the csq-dashboard Render service serves the tenant app only, per the owner's instruction.

## 3.0.0 — 2026-11-01 (branch `feat/contact-tags-and-campaigns`)

Contact classification + campaigns (message blasting). Design + all owner decisions:
`docs/plans/2026-11-01-feature-plan-contact-tags-and-campaigns.md`. Major: schema changes.

- **Contact tags & categories:** a contact may belong to multiple categories and multiple tags
  (`Category` taxonomy + `ContactCategory`/`ContactTag` joins, mirroring `ConversationTag`).
  Category CRUD (upsert-by-name, OWNER-only, delete detaches never deletes), contacts list
  filters by category/tag, contact PUT with replace-set semantics (unknown ids → 400, one
  transaction), chips + multi-select editors on the contacts page, a "Kategori Kontak" section
  on the Tag page, and category/tag chips with editors in the inbox contact panel.
- **Campaigns:** per-tenant message blasting over any connected WhatsApp channel. Audience =
  all contacts / categories / tags (resolved fresh at each fire) / a manual snapshot; content =
  internal template or fresh text with up to 4 uploaded images (stored in Postgres, served from
  the app's own domain so Meta can fetch them); schedule = once / daily / weekly / monthly /
  every N days in the platform timezone; a pacing delay spreads recipients via per-recipient
  `CampaignMessage` rows drained by the minute tick under a `SystemLock` lease — a blast
  survives restarts and resumes exactly where it stopped. Send policy per channel: Cloud API
  delivers free-form text/images inside the 24h customer-service window only (outside it,
  recipients are SKIPPED with a logged reason unless the campaign carries a pre-approved META
  template), Baileys delivers everything any time. Run history shows per-recipient statuses and
  skip reasons. Schedule math is pure with a 13/13 self-check.
- **Media:** raw-bytes image upload (5 MB, JPEG/PNG/WebP, no multipart parser) + a public
  immutable-cache serve route; `sendImage` added to both WhatsApp providers.
- **Permissions:** `User.canRunCampaigns` — the OWNER always runs campaigns; staff only when the
  owner toggles "Boleh jalankan kampanye" on the Team page. Carried through the auth session.
- **Inbox:** new `CAMPAIGN` message sender type (distinct from scenario sends; never triggers the
  AI agent and never marks a pending question as answered).

## 2.0.0 — 2026-11-01

All 10 defects from the 2026-10-31 deep dive fixed (design + evidence: `docs/plans/2026-10-31-fix-plan-10-defects.md`). Major because the schema changed and one API route was removed.

- **Agent turn (D1):** the per-conversation advisory lock held a DB transaction (and a pooled connection) across LLM HTTP latency — production showed expired transactions, pool exhaustion, and 21 customer-facing error apologies. Replaced by a lease on the Conversation row (`turnLockId`/`turnLockedAt`, 3-min stale window) plus a busy-skip drain loop that answers any message that arrived mid-turn; LLM calls get a 30s timeout, one retry on 429/5xx, and a 90s whole-turn budget.
- **Inbound idempotency (D3):** partial unique index on `(tenantId, waMessageId)`; Meta redeliveries no longer store a second row or run a second agent turn (the 11 duplicate production rows were deduplicated first). The webhook now ACKs before ingesting.
- **History window (D4):** the replayed transcript was the *oldest* 20 messages of the window and duplicated the trigger message; now newest-20 in order, trigger included exactly once.
- **Customer scope (D2):** `customer.read/update` and `order.read/list` accepted a model-supplied phone, letting one customer read another's data. In the agent path identity is now hard-scoped to the conversation (denied + audited otherwise); the session-authenticated HTTP gateway keeps explicit-phone lookups.
- **Removed:** `/api/agents/[agentId]/chat` (D5) — no consumer, and its advisory lock never held.
- **Media handling (D6):** new `Message.kind` (TEXT/MEDIA/OTHER). Captions count as text; uncaptioned media is stored with a placeholder and gets ONE debounced courtesy reply per 10 minutes; reactions/system events are stored silently. Baileys no longer drops media without a caption, and `[image]` never reaches the LLM.
- **Inbox stream (D7):** overlap window + id de-duplication replaces the strict `>` cursor that dropped same-second messages.
- **DB hardening (D8/D9/D10b):** HNSW index for `knowledge.search`; RLS policies on all 30 tenant-scoped tables (10 were missing; +1 follow-up for `TenantCredential`); unique `Pipeline.tenantId` with a race-free upsert seed.
- **Hygiene (D10a–g):** `order.list` real pagination; Google OAuth tokens moved to a new `TenantCredential` table and the legacy `settings.googleSheets` key dropped; cron ticks single-instance via a `SystemLock` lease; the event bus is fully typed (no `as` casts anywhere in the codebase); 598 CP1252-mojibake sequences decoded back to the original characters + `npm run check:encoding` guard; deployment docs cover self-hosted vs managed Postgres.
- **Tooling:** `npm run db:migration-checksums` (Neon MCP apply workflow) and two assert-based self-checks (`scripts/self-check-scope.ts`, `scripts/self-check-inbound-classify.ts`).

## 1.4.0 — 2026-10-26

Customer lifecycle timeline (Riwayat) in the inbox contact panel.

- **Added:** `GET /api/dashboard/inbox/conversations/[id]/history` — merges first-chat, orders (by customer phone), and pipeline stage moves (with AI vs human attribution) into one bounded, newest-first timeline; stage/user names resolved in batched lookups, not per-row.
- **Added:** Riwayat section in the contact-details panel (desktop pane + mobile drawer): per-event icon, text, short id-ID date. Empty state shown when only the first-chat anchor exists.

## 1.3.0 — 2026-10-25

Provider-neutral LLM config.

- **Changed:** `LLM_EMBEDDING_MODEL` no longer has a provider-specific default — it must be set explicitly; unset = embeddings unconfigured (knowledge.search degrades to keyword search). All Fireworks references removed from code defaults, compose, env examples, README.

## 1.2.10 — 2026-10-25

Decision record: multi-agent discussion documented.

- **Added:** `docs/research/2026-10-25-project-discussion.md` — first project-discussion record: multi-agent capability stays, single-CS-agent focus, owner-ops agent deferred to phase 2 with security prerequisites (owner-phone allowlist + confirmation loop for writes). File also documents the purpose + update convention for `*-project-discussion.md` files.

## 1.2.9 — 2026-10-25

Project descriptions updated: HackFest framing removed — the project is now described as an active product, not a hackathon entry.

- **Changed:** README and package.json descriptions drop the "HackFest MVP" framing.
- **Changed:** CLAUDE.md / AGENTS.md project-status sections rewritten for the current state (scaffolding landed, direct LLM runtime, OpenClaw gone).
- **Added:** This changelog (`Changelogs.md`), backfilled from commit history.
- **Added:** Version discipline — `package.json` version now tracked (started at 1.2.8 to match the OpenClaw removal release).

## 1.2.8 — 2026-10-25

Direct OpenAI-compatible agent runtime; OpenClaw removed.

- **Removed:** OpenClaw sidecar — per-tenant cells, fleet provisioning, docker-socket mount, `x-openclaw-api-key` tool auth, reprovision endpoint, OpenClaw settings card (`d7ac2bb`, `3e38e3c`).
- **Changed:** Agent loop (`src/services/llm-runtime.ts`) drives any OpenAI-compatible provider directly via `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_CHAT_MODEL` — one provider serves agent chat, scenario AI, and embeddings (provider-agnostic: Fireworks, OpenAI, Groq, OpenRouter, local vLLM).
- **Changed:** Session context replaced by bounded replay of the last 20 messages within the 1h window from our own Message rows; internal notes excluded.
- **Changed:** Deploying an agent is a pure status flip (DRAFT → ACTIVE) — no external provisioning.
- **Removed (db):** `openclaw*` + `cellStatus` columns from Tenant/Agent/Conversation (migration `20261025000000_remove_openclaw_cells`).
- **Fixed:** BOM byte stripped from the removal migration (`3e38e3c`).

## 0.10.7 — 2026-09-24

Message template manager + inbox polish.

- **Added:** Message template manager (dashboard UI + API) with kind-driven form fields, guided key dropdown, unique keys (`ce6a9ea`, `4573a9d`).
- **Added:** Automatic session-close message on 1h idle.
- **Added:** WhatsApp-style unread badges on the conversation list (`67162f7`).
- **Added:** Session-based agent context with 1h TTL, `order.list` tool, WhatsApp message formatting (`ceb8363`).
- **Added:** Tone rules, human order numbers, pre-line chat layout, read ticks + typing indicator (`c50bec0`).
- **Added:** Server-generated verify token, rotated on disconnect; webhook setup box promoted in Saluran step 2 (`89be0fa`, `ed8a5c1`, `bf5f18b`).
- **Added:** Bounded in-memory diagnostics for rejected inbound webhook POSTs (`ad088ed`).
- **Fixed:** Emoji whitelist + scope guard against off-topic prompt injection (`15a0e5e`).
- **Fixed:** Live conversation list + full refetch on SSE reconnect (`877bef1`).
- **Fixed:** Legacy demo verify-token treated as weak — backfilled with a real token (`77fd187`).

## 0.9.6 — 2026-09-23

Channel UX hardening (continuation of 0.9.5 rollout).

- **Added:** Webhook URL + verify token shown on the connected channel card (`ceed349`).
- **Fixed:** Baileys downgraded 7.0.0-rc14 → 6.7.24 — the rc line failed before QR (`0a14d73`).
- **Docs:** End-to-end flow diagrams consolidated into one user-level image (`95c217b`, `44c7ae2`); marketing video script (`c7151a5`).

## 0.8.5 — 2026-09-19

Provider swap (later reverted in 1.2.8) + docs.

- **Changed (later reverted):** Fireworks → Cloudflare Workers AI for embeddings, scenario AI, agent model (`8c72e90`).

## 0.7.4 — 2026-09-01

Scenario engine expansion.

- **Added:** Scenario `ai`, `setStage`, `assign`, `email` modules for the visual builder (`9eb3740`).
- **Added:** ON_SCHEDULE + ON_NO_REPLY triggers, stage dropdown on setStage (`4fae4ce`).
- **Added:** Per-tenant email integration — SMTP or Resend (`fab2174`).

## 0.6.3 — 2026-08-25

Landing page spec-driven redesign.

- **Added:** Hero video, triptych, cost calculator with free add-ons, FAQ/CTA/footer (`6cff051`, `0d39d40`).
- **Added:** ChatCircleDots logo mark (`6cf8a3f`).
- **Fixed:** Mobile stacking/overflow across landing sections (`842f057`, `1454eaa`, `7d23c0e`).

## 0.5.2 — 2026-08-24

Landing iteration (multiple hero/layout passes, `f429207` → `2514a68`).

- **Added:** Hero background video, kinetic-typography hero, bento layout, scrub principles (`e38e92e`, `d7bef3a`, `a2bd4e2`).
- **Fixed:** Hero height/spacing responsiveness; z-index and alignment nits.

## 0.4.1 — 2026-08-23

Inbox/tags/pipeline polish.

- **Added:** Tag colors, collapsible conversation details pane, pipeline card popup (`503fc60`).
- **Added:** Per-page SEO titles + marketing landing page (`0f18f7d`).

## 0.3.0 — 2026-08-22

Visual automation builder + pipeline + big hardening pass.

- **Added:** Visual drag-and-drop scenario builder (`18bdfa2`, `8b802ce`, `1121511`, `c2908ea`).
- **Added:** Deal-stage pipeline — kanban, funnel, stage settings, AI auto-move (`d6f2173`).
- **Added:** Type-aware data sources — agent knows WHAT each source is (`10878f8`, `6c2515c`).
- **Added:** Excel upload + Google Sheets connect/disconnect, multi-spreadsheet (`207d899`).
- **Added:** Human handoff + customer identity capture (name/email) (`d22231f`).
- **Fixed:** Security pass — OWNER role gates, tenant filters, honest RLS docs, type safety (`4a0be52`).
- **Fixed:** Ingestion — Excel source priority, atomicity, row cap, SKU unique (`e2236e0`).
- **Fixed:** Agent — tool-call JSON.parse guard, handoff history, test-chat lock (`c97a8b3`).
- **Fixed:** Deploy — container limits, build-in-CI, .dockerignore (`a0ea0bf`).

## 0.2.0 — 2026-08-21

Agent flow gaps closed + inbox tag/template UX.

- **Added:** All remaining agent-flow gaps closed (G1, G2, G4–G10) (`114521e`).
- **Added:** `source.search` tool + Sync Sekarang (`6c2515c`).
- **Fixed:** Sheets sync — real error surfaced, config validated, ERROR sources auto-retry on redeploy (`a080b5e`, `c6857b5`).
- **Fixed:** Inbox tag picker clipping, filters, template send (`019454d`).

## 0.1.1 — 2026-08-20

Knowledge retrieval + Baileys stability.

- **Added:** On-demand pgvector semantic retrieval via embeddings (`b9b91d1`).
- **Added:** Real phone number resolution (WhatsApp LID → PN) (`d8e7dd1`).
- **Fixed:** Baileys — creds stored in Postgres (no re-pair on restart), full remoteJid, text extraction, keepalive/heartbeat (`af235b3`, `d6550c9`, `dc85bfe`, `d2b9323`).
- **Fixed:** Agent skips disconnected channels; Putuskan actually disconnects (`fad63ec`, `8cab3a8`).

## 0.1.0 — 2026-08-17 → 2026-08-19

Initial MVP — phases 0–10.

- **Added:** Full scaffolding through CRM inbox + agent runtime (`0230704`), dashboard shell + all pages (`978a7b0`), Saluran wizard + Baileys/Cloud API channels (`273d307`, `36235e7`), multi-agent creation with per-tenant runtime cells (`3b961c1`), production Docker/VPS stack (`5bede51`), demo seed (Toko Kopi Nusantara).
- **Fixed:** Webhook fail-closed, RLS policies, auth hardening, ingestion validation (batch A–K, `44b2fcf` → `2a3edd9`).
