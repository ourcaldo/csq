# 26. Scenario Module Additions (2026-11-18)

Owner request 2026-11-18, three additions to the scenario (automation) module
and the inbox. All on branch `monorepo` (testing stack).

## 26.1 Trigger: handoff to a human agent

`ON_HANDOFF` ("Dialihkan ke agen manusia") starts a scenario run when a chat is
transferred to a human. It fires on all three handoff paths:

- the AI agent's `conversation.handoff` tool (customer asks for a human),
- the dashboard assignment picker (`assignConversation`),
- the AI-failure escalation (retries exhausted, conversation lands on the owner).

A transfer to a human counts; assigning back to the AI or clearing the
assignment never fires. Run dedup key is `conversationId:assigneeUserId`, so the
same handoff cannot double-fire but a later transfer to a *different* human can
re-run the scenario. The worker process now registers the scenario engine
(previously only the dashboard and api did), so event-bus triggers emitted from
Baileys-side code (inbound, handoff tool) actually fire there.

## 26.2 Send module: arbitrary destination

The Kirim Pesan node gains an optional `to` field (Tujuan). Empty = the
conversation's customer (unchanged behavior). A WhatsApp number in it sends the
message to that number instead: the number is normalized (08xx to 628xx, same
rule as campaigns), a conversation is find-or-created for the destination on
the same channel, and the message is recorded on the destination's thread. The
Cloud API 24h window is checked against the destination's thread (skip + audit
on closed window, never a silent drop). `{{variable}}` tags are interpolated in
`to` as well, so `{{customer_phone}}` resolves to the run's customer.

## 26.3 Template picker in the conversation panel

The inbox chat panel's Template button previously required hand-typing the name
of a Meta-approved template. It now lists the tenant's saved templates
(Template Pesan page, `Tenant.settings.messageTemplates`):

- **ATTCos kind** (free text the owner wrote): sent as a normal reply through the
  regular send path - the 24h Cloud API window applies, same as typing it.
- **META kind** (name of a template approved in Meta Business Manager): sent
  through the template route - the only compliant path outside the 24h window.

No new template storage was added; both kinds already exist on the Template
Pesan page.

## 26.4 Template Meta sync and internal quick messages (amendment 2026-12-20)

Owner request 2026-12-20: Meta templates must sync from Meta, not be typed
manually; internal templates / quick messages stay.

- **Internal / quick message (kind `ATTCos`)**: unchanged free-form text owned
  by the tenant, edited on the Template Pesan page, sent as a normal reply
  inside the 24h window. Also used as the inbox `/` picker shortcut.
- **Meta (kind `META`)**: read-only in the dashboard, populated by
  `POST /api/dashboard/templates/sync` (owner, `template.kelola`). Sync pulls
  `GET /{wabaId}/message_templates` for every CONNECTED Cloud API channel
  using the channel token and WABA ID (`Channel.wabaId` or
  `config.businessAccountId`), stores Meta template id, status, category,
  components JSON, reject reason, quality score, BODY preview, and sync
  timestamp in `Tenant.settings.messageTemplates`. Matching existing entries
  keep their id/key/label; stale entries are removed; entries from a WABA
  whose sync failed are preserved. Cloud API connect also triggers a
  best-effort sync when a WABA ID is present.
- Manual create/edit/delete of `META` entries was rejected server-side in the
  first sync amendment; amended 2026-12-23 (see below): edit and delete are now
  proxied to the Graph API and followed by a sync, so Meta stays the source of
  truth.
- Cloud API channel connect now stores `wabaId` from the optional WABA ID
  field (`config.businessAccountId`), and edit keeps stored token/app secret
  when fields are left blank.
- Campaigns using a synced Meta template may leave the campaign body blank;
  the synced BODY text is used for Baileys/preview.
- **Create Meta template from dashboard (amendment 2026-12-20, extended
  2026-12-22)**: the Template Pesan page has a `Tambah Template Meta` form
  (name, language, category, body) posting to
  `POST /api/dashboard/templates/meta` (owner, `template.kelola`). The form
  includes a `Saluran / WABA Tujuan` selector populated from connected Cloud
  API channels with a WABA ID; the request sends `channelId`, and the server
  calls `POST /{wabaId}/message_templates` on that channel's WABA, then runs
  the normal sync so the new template appears immediately as `PENDING` until
  Meta approves or rejects it. Body-only templates without `{{variables}}`
  are accepted; the form rejects variable text because Meta requires sample
  values for each variable. A single-WABA tenant defaults to that WABA; a
  multi-WABA tenant must choose a target.
- **Sync source visibility (2026-12-22, table redesign 2026-12-23)**:
  `GET /api/dashboard/templates` returns `metaTargets` (connected Cloud API
  channels with safe label, WABA ID, phone number, no tokens). The Template
  Pesan page is a table (Nama Template, Tipe Template, Format, Saluran,
  Bahasa, Kategori, Status, Aksi) with a `Semua Saluran` filter, pagination,
  and channel names shown instead of raw WABA IDs. A Sync Meta response still
  includes per-source results (`sources: [{ channelId, label, wabaId,
  synced, error? }]`) for API callers, but the dashboard no longer renders the
  sync result card after sync (removed 2026-12-23; a toast confirms the
  result). Sync still pulls `GET /{wabaId}/message_templates` from every
  connected Cloud API WABA and preserves entries from a WABA whose sync
  failed.
- **Channel-scoped Meta template send (2026-12-23)**: a Meta template
  belongs to one WABA, so sending it through a Cloud API channel from another
  WABA fails at Meta with 132001 (template not found). The inbox `/` template
  picker now filters META templates to the WABA of the reply-from Cloud API
  channel and hides META templates on Baileys; the inbox template endpoint
  accepts the optional reply-from `channelId` and validates name/language/WABA
  before enqueuing. The campaign wizard filters META templates by the selected
  Cloud API channel's WABA, and campaign create/update/activate reject a
  template whose WABA does not match the campaign channel.
- **Template table actions and filter modal (2026-12-23)**: the Template
  Pesan table row now shows only the template name (plus the `Sistem` badge
  for system quick messages), without the secondary label/key line or body
  preview. Each row has `Lihat detail` (modal with name, template ID, category,
  status, language, type, platform, last sync time, and body), `Edit`, and
  `Hapus` (confirmation modal); edit/delete stay owner-only
  (`template.kelola`). Internal quick messages keep the existing quick-message
  drawer and local delete. Meta templates edit via
  `PUT /api/dashboard/templates/meta` (body-only, status must be `APPROVED`,
  `REJECTED`, or `PAUSED`, no `{{variables}}`) which calls
  `POST /{templateId}` with the existing components JSON and the BODY text
  swapped, then syncs. Meta templates delete via
  `DELETE /api/dashboard/templates?id=` which calls
  `DELETE /{wabaId}/message_templates?hsm_id={id}&name={name}` and then syncs;
  `DISABLED` templates are rejected before Meta. The toolbar's inline
  kind/channel/search controls were replaced by a `Filter` modal with search by
  template name, Saluran / Inbox, WABA, Kategori, Status, and Format, plus
  `Atur Ulang` and `Terapkan`; the button shows the active filter count and an
  inline `Hapus filter` shortcut appears when filters are active.
- **Template send UX and delivery receipts (2026-12-23)**: sending a Meta
  template from the inbox now stores the template BODY text as the Message
  body instead of the `[Template: name]` marker, so the thread bubble and the
  left conversation-list preview read like a normal outgoing message. Legacy
  marker rows are resolved to the synced template body in
  `GET /api/dashboard/inbox/conversations`. The chat panel appends an
  optimistic pending bubble immediately when a template is chosen and
  reconciles it with the server row when the POST resolves, removing the
  worker-outbox wait from the visible UI. Cloud API delivery receipts
  (`value.statuses`) are now parsed by `parseCloudApiStatuses`; the webhook
  verifies the signature as for inbound groups and a `failed` receipt marks
  the matching `OutboundMessage` row `FAILED` with Meta's error reason (e.g.
  131026, 131042). The inbox messages API joins outbound rows by
  `waMessageId` and returns `deliveryStatus`/`deliveryError`; when Meta
  reports an async delivery failure, the bubble shows a red exclamation icon
  to its left and the error text appears in a tooltip on hover/focus.
- Not in this amendment: template variable components on create, edit, or
  send, buttons/header/media components, and webhook-driven template approval
  status refresh (Sync button refreshes template status).
