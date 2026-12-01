# Full Code Audit (owner request 2026-11-29)

Status: report + fixes. All H/M/L items below are **fixed** as of 2026-11-29
(commits listed in the fix-status table); the E items are deferred. No
fixes are deployed yet at the time of this update.

Method: four parallel read-only audits (packages/core; apps/dashboard;
apps/api + apps/worker; apps/admin + apps/web + root), then consolidated
and de-duplicated below. Every finding names the file(s) that carry the
issue, the files attached to it, and a concrete fix. Severity: H = live
production risk or money/data loss, M = real defect needing a fix, L =
low-impact defect or hardening, E = enhancement.

Counts: **3 H, 29 M, 30 L, 8 E** (70 consolidated findings).

## Fix status (2026-11-29)

| ID | Fix commit(s) | Status |
|---|---|---|
| H1 | `3a1520f` | FIXED |
| H2 | `fe4eb06` | FIXED |
| H3 | `b7a6215` | FIXED |
| M1 | `a10827b` | FIXED |
| M2 | `be1af9e` (api) + `6e48902` (dashboard) + `685bd0c` (admin) | FIXED |
| M3 | `f5ba21f` | FIXED |
| M4 | `598b128` | FIXED |
| M5 | `60cba47` (+ `598b128`) | FIXED |
| M6 | `2232db9` | FIXED |
| M7 | `a0cfedf` (api/core) + `325065c` (dashboard) | FIXED |
| M8 | `5130f70` | FIXED |
| M9 | `b10e5e9` | FIXED |
| M10 | `031e90d` | FIXED (residual: full connect-time pinning needs an undici dispatcher; the realistic provider-host surface is closed) |
| M11 | `39f02b5` | FIXED |
| M12 | `1ebf76e` | FIXED |
| M13 | `f9533d0` | FIXED |
| M14 | `21f1cec` (dashboard); core tool verified already race-free | FIXED |
| M15 | `03ba182` | FIXED |
| M16 | `2cb5f8b` | FIXED |
| M17 | `aadd830` | FIXED |
| M18 | `c15fe75` (dashboard) + `80eec77` (admin) | FIXED |
| M19 | `fec7649` | FIXED |
| M20 | `ea95c2c` | FIXED |
| M21 | `ce0071b` | FIXED |
| M22 | `0fd67b3` (cap 500 + total, not cursor pagination) | FIXED |
| M23 | `6bd5233` | FIXED |
| M24 | `481f54a` | FIXED |
| M25 | `280a814` (limitation: AdminUser has no password stamp, so outstanding admin JWTs survive a change) | FIXED |
| M26 | `c669d37` | FIXED |
| M27 | `1403f51` (dashboard) + `c62136b` (admin/web) | FIXED |
| M28 | `f96e8a1` | FIXED |
| M29 | `406b642` | FIXED |
| L1 | - | SKIPPED: concurrency overshoot is accepted by PRD 14; the ledger records it |
| L2 | `1c408a4` | FIXED |
| L3 | `34edefd` | FIXED |
| L4 | `e947bcf` | FIXED |
| L5 | `a4bcb4c` | FIXED |
| L6 | `d1bfe01` | FIXED |
| L7 | `4fb83b8` | FIXED |
| L8 | `618d31b` | FIXED |
| L9 | `1e871ab` | FIXED |
| L10 | `e36e788` | FIXED |
| L11 | `ad7b09e` | FIXED |
| L12 | `d91257d` | FIXED |
| L13 | `6f63b67` | FIXED |
| L14 | `09e312a` | FIXED |
| L15 | `c8076ba` | FIXED |
| L16 | `fdadb65` (caps: campaigns 200, export 10k, approvals 200) | FIXED |
| L17 | `8d8e467` | FIXED |
| L18 | `dcaf554` | FIXED |
| L19 | `9253468` | FIXED |
| L20 | `1b48735` | FIXED |
| L21 | `46fdfae` | FIXED |
| L22 | `5c8d68d` | FIXED |
| L23 | `24e3097` | FIXED |
| L24 | `05f55cb` | FIXED |
| L25 | `a1c1f9e` | FIXED |
| L26 | `f9adef6` | FIXED |
| L27 | `3249dad` | FIXED |
| L28 | `c976ce6` (production must set `NEXT_PUBLIC_SITE_URL`; fallback is a placeholder) | FIXED |
| L29 | `109aa08` | FIXED |
| L30 | - | CLOSED by the M2/M3 fixes |

Gate used for the whole batch: root `npm run check:all` (prisma generate +
tsc for dashboard/admin/api/web/worker + encoding + raw-sql), plus the
per-round lint and targeted self-checks (baileys backoff, login throttle,
SSRF guard + redirects).

## Live verification (2026-11-29, after deploy f1ef792)

Exercised end to end on the clone with a temp tenant/admin (deleted
after, cascade verified):

- **H3**: 1.2 MB webhook POST -> 413.
- **M14**: two concurrent orders for the last unit -> exactly one 201,
  one 400, stock ends at 0 (not negative), one order row.
- **M17**: push subscribe with `https://evil.example/x` -> 400; FCM
  endpoint -> 200.
- **M21**: conversation PATCH returns 20 messages of a 30-message thread.
- **M22**: tenants API returns `total` + bounded items.
- **M23**: typing in admin quick-jump does not navigate; Enter does.
- **M25**: wrong current password -> 400; correct -> 200; login with the
  rotated password works.
- **M26**: `admin.login` audit rows written on sign-in.
- **M28**: delete with a live channel ran the happy path (worker
  confirmed DISCONNECT, then deleted); the 409 refusal branch needs a
  down worker - code-verified only.
- **M5**: partial unique index `(tenantId, idempotencyKey)` confirmed on
  the live DB; route-level dedupe needs a connected channel + real send
  to exercise - not run.
- **M27**: security headers live on dashboard and admin.

Blocked or not runtime-testable: **M15** needs the `GOOGLE_*` env the
dashboard does not have (owner action); **H1/H2/M4/M9/M11/M12/M13** need
provider/LLM failures or socket events to trigger; the rest are covered
by gates, self-checks, and code reading.

Top three to fix first: H1 (duplicate orders on send retry), H2 (campaign
double blast), H3 (webhook OOM). Then M4/M5 (outbox send races), M11
(audit failure -> duplicate orders), M1/M2 (rate-limit bypass family).

---

## HIGH

### H1. Agent turn retry re-executes mutating tools after a send failure
**Issue.** `runAgentReply`'s retry loop wraps the whole drain, including
the terminal `sendAgentMessage`. When the send fails (provider timeout,
outbox error), the retry re-runs `runTurn` - a fresh LLM call - and every
tool call executes again. `order.create` and inventory decrements are not
idempotent, so a flaky provider after a successful `order.create` produces
up to 10 duplicate orders and repeated stock decrements per customer turn.
**Files with the issue.** `packages/core/src/lib/agent-loop.ts` (retry
loop ~622-641; drain `drainUnansweredInbound` ~477; terminal send ~777).
**Attached files.** `packages/core/src/tools/execute.ts` (no per-turn
idempotency), `packages/core/src/tools/order.ts` (non-idempotent create,
stock decrement), `packages/core/src/tools/inventory.ts`,
`packages/core/src/lib/agent-outbox.ts` (send path).
**Fix.** Separate turn computation from delivery: run the LLM turn once,
persist the reply (or hand it to the outbox), and retry only the send. If
a full retry is kept, make tool execution idempotent per turn ref (the
same `chargeRef` the credit ledger uses) - e.g. stamp tool executions
with the turn ref and skip already-executed mutations on retry. At
minimum, never re-invoke the LLM when only the send failed.

### H2. Campaign fire is not atomic; a crash re-fires the whole blast
**Issue.** `fireCampaign` creates the run + up to 5.000 recipient rows,
then separately updates the campaign (`nextRunAt`/status). A crash or a
failed update between those steps leaves `nextRunAt` in the past - the
next tick fires the campaign again: duplicate runs, duplicate rows, every
recipient messaged twice. Scheduled and ONCE campaigns are both exposed.
**Files with the issue.** `packages/core/src/lib/campaign-engine.ts`
(fire sequence ~158-193).
**Attached files.** schema `Campaign`, `CampaignRun`, `CampaignMessage`;
`packages/core/src/services/scheduler.ts` (tick driver).
**Fix.** Wrap run + rows + campaign update in one transaction, or claim
the campaign first with `updateMany({ where: { id, nextRunAt: { lte:
now } } })` and abort when 0 rows updated. Add a dedup guard
(campaignId + window) on `CampaignMessage` for defense in depth.

### H3. Unauthenticated webhook reads an unbounded raw body
**Issue.** The WhatsApp webhook route disables Next's body parser and
accumulates the raw request body with no size cap, before any signature
check. A multi-GB POST OOMs the API service; the per-IP rate limit does
not bound body size. This is the one unauthenticated endpoint that reads
arbitrary bytes.
**Files with the issue.** `apps/api/src/pages/api/webhooks/whatsapp.ts`
(parser off ~29; `readRawBody` ~31-38; consumed ~115-120).
**Attached files.** `apps/api/src/pages/api/webhooks/*` (any sibling raw
routes), Render service config (memory ceiling).
**Fix.** Reject requests whose `content-length` exceeds ~1 MB with 413
before reading, and abort the accumulator at a hard byte cap (destroy the
stream). Verify the signature before buffering anything else.

---

## MEDIUM

### M1. Rate limits key on a client-supplied IP header
**Issue.** `clientIp` returns `X-Real-IP` verbatim. On the current
hosting nothing sets that header, so any client can mint a fresh identity
per request and bypass every IP-keyed limit: webhook 120/min, login
10/min, API token mint/refresh, admin login.
**Files.** `packages/core/src/lib/client-ip.ts:15-16`.
**Attached.** `apps/api/src/pages/api/webhooks/whatsapp.ts:72,106`;
`apps/api/src/pages/api/v1/auth/token.ts:32`; `refresh.ts:30`;
`apps/dashboard` login limiter (`packages/core/src/lib/auth.ts:47-48`);
`apps/admin` login limiter.
**Fix.** Only trust a header the edge provably sets; otherwise use the
socket address or the last entry of `X-Forwarded-For` (Render appends
it). Verify against the live service before shipping.

### M2. No per-account throttling on any login realm
**Issue.** Login throttling is per-IP only everywhere. Distributed
credential stuffing against a single email (dashboard owner, API token
mint, admin console) is unthrottled.
**Files.** `apps/api/src/pages/api/v1/auth/token.ts:32`;
`apps/api/src/pages/api/v1/auth/refresh.ts:30`;
`apps/admin/src/lib/admin-auth.ts` (authorize); dashboard login via
`packages/core/src/lib/auth.ts:47-48`.
**Fix.** Add a per-email/per-account sliding-window counter (e.g. 10
failures -> 15-minute lockout or exponential delay) in a shared helper,
keep per-IP as the second layer.

### M3. Public registration has no rate limit
**Issue.** `/api/auth/register` creates tenants and owner users with no
limit; a script can mass-create tenants (DB bloat, slug squatting,
provisioning abuse).
**Files.** `apps/dashboard/src/pages/api/auth/register.ts`.
**Attached.** `packages/core/src/lib/auth.ts` (`checkRateLimit` exists -
reuse it).
**Fix.** Apply `checkRateLimit` at the top (e.g. 5/hour per IP).

### M4. Outbox claim race, no stale-SENDING reaper, cancel/claim race
**Issue.** The drain claims a row with a plain `update` after a
`findMany` (not conditional on `QUEUED`); the 60s system lock can expire
mid-drain (50 sends x 30s timeouts), letting a second instance re-send
the same rows. The API-side timeout-cancel only cancels rows still
`QUEUED`, so a claimed row is both cancelled and sent. A row stuck
`SENDING` after a worker crash is never reset.
**Files.** `packages/core/src/lib/outbox.ts` (claim ~101-110; cancel
~71-78; drain loop).
**Attached.** `apps/api/src/pages/api/v1/messages.ts` (awaitOutbound
caller); `packages/core/src/services/scheduler.ts` (tick).
**Fix.** Claim with `updateMany({ where: { id, status: "QUEUED" }, data:
{ status: "SENDING" } })` and abort on 0; treat `SENDING` as
non-cancellable in `awaitOutbound`; add a reaper that flips `SENDING`
older than N minutes to `FAILED` (mirror the campaign engine's
SENDING-reset).

### M5. API send idempotency gap: timeout then caller retry double-sends
**Issue.** `/api/v1/messages` waits up to 20s, then returns 502 while the
worker may deliver seconds later. A retrying caller sends the customer
the same message twice. No idempotency key exists.
**Files.** `apps/api/src/pages/api/v1/messages.ts:241-247`.
**Attached.** `packages/core/src/lib/outbox.ts` (`awaitOutbound`).
**Fix.** Accept an `Idempotency-Key` header, dedupe the outbox enqueue on
it (unique index), and return the first attempt's real outcome.

### M6. Unbounded media download into memory
**Issue.** Media fetch reads the full `arrayBuffer()` before checking the
size cap; a hostile/huge response OOMs the process. Same pattern in the
Cloud API media downloader.
**Files.** `apps/api/src/pages/api/v1/messages.ts:65-67`;
`packages/core/src/services/whatsapp.ts:128`.
**Fix.** Reject on `content-length` before reading, and stream-count
bytes with an abort at the cap.

### M7. MediaAsset rows orphaned (redelivery, window-closed, logo replace)
**Issue.** The asset is inserted before the message; Meta redelivers
webhooks routinely, so every media redelivery orphans a fresh <=10 MB row
(leaking quota and storage). Same orphan on the 24h-window 422 path, and
`settings/logo.ts` never deletes the previous logo asset, permanently
consuming storage quota.
**Files.** `packages/core/src/lib/inbox.ts:418-473` (P2002 path);
`apps/api/src/pages/api/v1/messages.ts:139-188`;
`apps/dashboard/src/pages/api/dashboard/settings/logo.ts:80,103-111`.
**Attached.** `packages/core/src/lib/media-quota.ts` (counts orphans).
**Fix.** Insert the message first (or delete the asset in the P2002/422
catch); skip the download when the `waMessageId` already exists; delete
the replaced logo asset.

### M8. API media-send path bypasses the tenant media quota
**Issue.** The dashboard upload routes call `checkMediaQuota`, but
`/api/v1/messages` media storage does not - a Free tenant can write
unbounded 10 MB blobs at 60 req/min.
**Files.** `apps/api/src/pages/api/v1/messages.ts:139-151`.
**Attached.** `packages/core/src/lib/media-quota.ts`.
**Fix.** Call `checkMediaQuota(tenantId, bytes)` before
`mediaAsset.create`, same 403 as the dashboard.

### M9. Baileys reconnect storm and status-blind reconnect
**Issue.** Every socket close triggers an immediate reconnect - only
error 500 is rate-limited - so 408/428/515 spin connect/close hot,
burning CPU, DB writes, and risking a WhatsApp 440. Separately, the close
handler reconnects without checking channel status, so a channel marked
DISCONNECTED or archived out-of-band gets resurrected with a live
socket.
**Files.** `packages/core/src/services/baileys.ts:648-658` (close
handler; reconnect), plus `connectBaileysChannel` inner.
**Fix.** Exponential backoff with jitter per close code (5s -> 5 min
cap), reset on OPEN; in the reconnect path bail unless
`fresh.status === "CONNECTED"` and not archived.
**Follow-up 2026-12-01.** The 20s heartbeat bypassed this backoff and
produced a ~2,478-attempt storm; fixed in `4ed8db0`, together with a
dead-session cap (10 closes without an OPEN -> markSessionDead). The
same incident exposed the stale WA-version root cause - see
`docs/report/2026-12-01-baileys-405-qr-incident.md`.

### M10. SSRF guard has a DNS-rebinding TOCTOU
**Issue.** The guard validates `dns.lookup` results, but `fetch`
re-resolves independently: attacker DNS can pass the check with a public
IP and connect with a private one. Only matters for attacker-controlled
hostnames (URL fetches from untrusted content).
**Files.** `packages/core/src/lib/ssrf-guard.ts:45-51,65`.
**Fix.** Pin the validated addresses (custom undici dispatcher/lookup) or
re-validate the connect-time IP, including on redirects.

### M11. Audit-write failure reports a committed tool write as failed
**Issue.** `logAction` has no catch; tool handlers audit after their
mutation commits. If the audit insert throws, `executeTool` returns
`internal_error` for an order that was actually created - the model
retries and creates a duplicate order.
**Files.** `packages/core/src/lib/audit.ts:24-41`.
**Attached.** `packages/core/src/tools/order.ts:398-404` (and every
handler calling `ctx.audit` after commit); `packages/core/src/tools/execute.ts:145-155`.
**Fix.** Make `logAction` fail-soft (catch + console.error) for success
paths; keep hard failure only where the audit is the point (approvals,
deletions).

### M12. Scenario engine: unguarded WAITING claim; ledger error fails the run
**Issue.** Resuming runs selects WAITING rows and flips to RUNNING
later, unguarded - two processes can advance the same run. The module
credit charge sits inside the node `try`, so a transient ledger error
fails the whole run (fail-closed), unlike the agent loop's deliberate
fail-open.
**Files.** `packages/core/src/lib/scenario-engine.ts` (resume ~949-961;
advance ~341-344; charge ~369-375; failRun ~426-439).
**Fix.** Claim with `updateMany({ where: { id, status: "WAITING" },
data: { status: "RUNNING" } })`, skip on 0; wrap the charge in its own
try/catch like the credit check above it.

### M13. No timeout on generateText/embeddings; avatar fetch
**Issue.** Scenario AI and embedding fetches carry no AbortSignal; a
hung socket wedges a scenario run in RUNNING forever (its concurrency
slot leaks) and can hang an agent turn past the lease-stale window. The
Baileys avatar fetch has the same gap (10s is enough there).
**Files.** `packages/core/src/services/llm.ts:65`;
`packages/core/src/services/embeddings.ts:67,113`;
`packages/core/src/services/baileys.ts:143-152`.
**Attached.** `llm-runtime.ts` and `guardrail.ts` (already correct -
copy their pattern).
**Fix.** `AbortSignal.timeout(...)` on each fetch.

### M14. Orders oversell stock under concurrency
**Issue.** Order creation checks stock then decrements in two steps;
two concurrent orders for the last unit both pass and drive stock
negative.
**Files.** `apps/dashboard/src/pages/api/dashboard/orders/create.ts:42-83`.
**Attached.** `packages/core/src/tools/order.ts` (agent-side order path
- verify it has the same race).
**Fix.** Single conditional decrement: `updateMany({ where: { productId,
quantity: { gte: qty } }, data: { decrement: qty } })`; fail the item
when 0 rows updated.

### M15. Google Sheets OAuth `state` is the tenantId, not a nonce
**Issue.** The callback only checks `state === sessionTenant`. Tenant ids
are not unguessable; an attacker who learns a victim tenant id can
trick a logged-in owner into binding the attacker's Google account to
the victim tenant - all subsequent imports (agent knowledge) come from
the attacker's sheet.
**Files.** `apps/dashboard/src/pages/api/import/sheets/auth.ts:25`;
`.../callback.ts:38-45`; `packages/core/src/services/sheets.ts:27`.
**Fix.** Issue a random one-time state in an httpOnly cookie at the auth
step; compare and clear it in the callback.

### M16. Detail GET routes skip the read-permission their list route enforces
**Issue.** `[id]` GET for campaigns, orders, and products checks session
only - any member can read individual records (orders carry customer
name/phone) even when their role is denied list access.
**Files.**
`apps/dashboard/src/pages/api/dashboard/campaigns/[id].ts:37`;
`apps/dashboard/src/pages/api/dashboard/orders/[id].ts:29`;
`apps/dashboard/src/pages/api/dashboard/products/[id].ts:25`.
**Fix.** Add the same `requirePermission` the list routes use
(`kampanye.lihat`, `pesanan.lihat`, `produk.lihat`).

### M17. Push-subscribe accepts arbitrary endpoint URLs
**Issue.** Any member can register `https://internal.host/x` as their
push endpoint; the worker then POSTs inbound-message payloads (customer
PII) to that URL on every message. No push-service allowlist, no
per-user cap.
**Files.** `apps/dashboard/src/pages/api/dashboard/notifications/subscribe.ts:16,41-58`.
**Attached.** the worker-side sender (notification dispatch).
**Fix.** Allowlist endpoint hosts (FCM/Mozilla/Apple/WNS), require
https, cap subscriptions per user (~10).

### M18. Zod/parse families turn bad input into unhandled 500s
**Issue.** Three sites `.parse`/parseInt untrusted input without
handling: channel connect config (500 on malformed `config`), campaign
list serialization (one bad stored `scheduleConfig` 500s the whole
list), and admin audit/guardrails pagination (`page=abc` ->
`skip=NaN` -> Prisma throws).
**Files.**
`apps/dashboard/src/pages/api/dashboard/channels/connect.ts:184,236`;
`apps/dashboard/src/pages/api/dashboard/campaigns/index.ts:213` and
`[id].ts:162`; `apps/admin/src/pages/api/admin/audit.ts:44-47`;
`.../guardrails.ts:48-50`.
**Fix.** `safeParse` + `VALIDATION_ERROR` 400s; clamp pagination
(`p >= 1`, size 1..100, `Number.isFinite`).

### M19. Invite accept is not atomic
**Issue.** Two simultaneous accepts of one token both pass the
`acceptedAt` check; the loser dies on the email unique constraint with
an unhandled 500, and a crash between user create and invite burn leaves
the token reusable. The unlimited-plan path takes no lock at all.
**Files.** `apps/dashboard/src/pages/api/team/accept.ts:102-167`.
**Fix.** Burn the invite atomically first
(`updateMany({ where: { id, acceptedAt: null } })`, abort on 0) inside
the same transaction as the user create; catch P2002 into a friendly
error.

### M20. Inbox conversations N+1 on the hot poll path
**Issue.** The conversations list runs one `message.count` per
conversation (up to 100/page) plus one LID->PN query per row, on every
~8s poll. Same per-row LID resolution in pipeline deals and contacts.
**Files.**
`apps/dashboard/src/pages/api/dashboard/inbox/conversations/index.ts:145-152,169`;
`pipeline/deals/index.ts`; `contacts/index.ts`.
**Fix.** One `groupBy({ by: ["conversationId"] })` count (the unread
path already does this), and batch or in-process cache the LID->PN map.

### M21. Conversation PATCH returns the entire message history
**Issue.** Assignment/status/reply-channel PATCH embeds `messages
orderBy asc` with no `take` - an old thread returns thousands of rows on
a trivial update. The GET branch correctly caps at 20.
**Files.** `apps/dashboard/src/pages/api/dashboard/inbox/conversations/[id].ts:220`.
**Fix.** Drop the embedded messages or `take` latest-N ordered desc like
the messages endpoint.

### M22. Admin tenants API loads every MediaAsset row
**Issue.** The tenants list includes all media rows for all tenants with
no pagination; real media volume OOMs or times out the route.
**Files.** `apps/admin/src/pages/api/admin/tenants/index.ts`.
**Fix.** `mediaAsset.groupBy({ by: ["tenantId"], _sum: { byteSize: true
} })` (the usage route already does this) + cursor pagination on tenants.

### M23. Admin quick-jump navigates on every keystroke
**Issue.** `quickJump` fires on `onChange` and router.pushes on the
first substring match ("t" -> Tenants); the search box is unusable and
yanks the operator off the page mid-task.
**Files.** `apps/admin/src/components/admin-shell.tsx:87,359-368`.
**Fix.** Jump only on Enter or an explicit result click.

### M24. Destructive admin actions have no confirmation
**Issue.** One click, no confirm: "Retry All" re-sends failed WhatsApp
messages to up to 20 real customers; channel Disconnect drops a live
socket (outage); tenant suspend/activate takes a business offline;
platform SMTP disconnect silently kills every tenant's outbound email.
**Files.** `apps/admin/src/pages/admin/operations.tsx:79,162-166`;
`.../channels.tsx:39-51,166-172`; `.../tenants/[id].tsx` (toggleStatus);
`.../email.tsx` (disconnect).
**Fix.** Route each through the shared `confirmAction` dialog (count +
recipient sample for Retry All).

### M25. Admin operators cannot change or rotate their own password
**Issue.** No change-password page/API exists in the admin app; the
create script prints "change it after first login" - impossible.
Operator credentials never expire.
**Files.** `apps/admin/src/lib/admin-auth.ts`;
`apps/admin/src/pages/admin/admins.tsx`; `apps/admin/scripts/create-admin.ts`.
**Fix.** Add a change-password endpoint + page (reuse the tenant
ubah-password pattern); add `mustChangePassword` for operator-created
credentials.

### M26. Admin login events are never audited
**Issue.** Successful logins, failures, and logouts in the admin realm
write no `AdminActionLog` rows; a credential-stuffing campaign against
the platform console leaves no trace on the Audit page.
**Files.** `apps/admin/src/lib/admin-auth.ts` (authorize/requireAdmin).
**Fix.** Audit `admin.login` success/failure (with IP) in `authorize`.

### M27. Missing security headers on all web surfaces
**Issue.** No `X-Frame-Options`/`frame-ancestors`, nosniff, or
Referrer-Policy on dashboard, admin, or web; the session-carrying
dashboard can be iframed (clickjacking on approve/send/delete actions).
**Files.** `apps/dashboard/next.config.mjs`; `apps/admin/next.config.mjs`;
`apps/web/next.config.mjs`.
**Fix.** Add a `headers()` block to each config
(frame-ancestors 'self', `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`).

### M28. Tenant deletion proceeds while channels may still be live
**Issue.** The delete route enqueues DISCONNECT commands, waits 12s,
then deletes unconditionally - and the cascade silently destroys any
pending commands. A live Baileys socket can outlive its tenant: the
WhatsApp session stays connected with messages going nowhere.
**Files.** `apps/admin/src/pages/api/admin/tenants/[id].ts:149-183`.
**Attached.** schema `ChannelCommand` (cascade), worker command drain.
**Fix.** Refuse deletion (or require an explicit force flag) while
`channelsDisconnected < channels.length`; explicitly expire pending
commands before the cascade.

### M29. No CI; root scripts cover a fraction of the repo
**Issue.** There is no CI at all; the root build only builds core +
dashboard. apps/web, admin, api, worker are never type-checked or built
by any script, so breakage surfaces only when Render builds after a push
(manual deploys make this worse - errors appear at deploy time).
**Files.** root `package.json`; `.github/` (absent).
**Fix.** Add a CI workflow (or root `check` script) running
`tsc --noEmit` for every app, lint, and the encoding/raw-sql gates;
optionally gate Render deploys on CI green.

---

## LOW

### L1. Credit gate is check-then-act
N concurrent turns can all pass the pre-check and overshoot the monthly
cap by the concurrency factor; the ledger records the overshoot. Files:
`packages/core/src/lib/agent-loop.ts:208-250`; `credits.ts:14-28`. Fix:
only if the cap must be hard - charge-first or an atomic counter; PRD 14
currently accepts the overshoot.
### L2. Order totals accumulate in JS floats
`total += subtotal.toNumber()` can drift a cent at .xx5 boundaries.
Files: `packages/core/src/tools/order.ts:335-336,361-380`. Fix: accumulate
with `Prisma.Decimal`.
### L3. `tenantActive` fails open on a missing tenant row
A deleted/typo tenantId counts as active and sends proceed.
Files: `packages/core/src/lib/tenant-status.ts:8-14`. Fix: require
`status === "ACTIVE"` (or existence).
### L4. Inventory snapshot + canonical row not transactional
A failure between the snapshot upsert and the Inventory update leaves
the two disagreeing. Files: `packages/core/src/tools/inventory.ts:126-149`
(the import-apply path does it correctly). Fix: wrap in
`withTenantTransaction`.
### L5. Approval burned before checking the tool exists
PENDING->APPROVED claim happens before `getTool`; a removed/renamed tool
consumes the approval permanently. Files:
`packages/core/src/tools/execute.ts:193-215`. Fix: check the tool first,
then claim.
### L6. Session-close not atomic with the send
A crash after send, before `markResolved`, re-sends the close message on
the next tick. Files: `packages/core/src/services/scheduler.ts`
(closeIdleSessions ~655-676). Fix: persist the close marker in the same
transaction as the send, or write it before sending.
### L7. 24h-window probes omit `tenantId`
`findFirst({ where: { conversationId } })` in the window probes - not a
leak today (uuid), but every other query scopes by tenant. Files:
`packages/core/src/lib/agent-outbox.ts:105-108`;
`campaign-engine.ts:341-345`. Fix: add `tenantId`.
### L8. Scenario AI prompt interpolates customer-controlled text raw
`{{customer_name}}` etc. reach the LLM unescaped; blast radius is the
scenario's own reply to that customer. Files:
`packages/core/src/lib/scenario-engine.ts:748-784,937-943`. Fix: strip
control characters, cap lengths on interpolated values.
### L9. Mixed `phone_number_id` batch is 400-discarded silently
Meta retries non-2xx; a persistently mixed batch is never ingested with
no alert. Files: `apps/api/src/pages/api/webhooks/whatsapp.ts:141-145`.
Fix: group by phone_number_id and process per group, or alert loudly.
### L10. Deals `from`/`to` unvalidated -> unhandled 500
`?from=banana` -> Invalid Date -> Prisma throws in a route with no
try/catch. Files: `apps/api/src/pages/api/v1/pipeline/deals/index.ts:70-79`;
`packages/core/src/lib/pipeline.ts:334-338`. Fix: validate in the query
schema (`z.string().date()`), wrap the query.
### L11. Unparseable inbound timestamp drops the message
`parseInt(timestamp)*1000` NaN -> create throws -> message lost with one
console line, no diag entry. Files:
`packages/core/src/services/whatsapp.ts:91`. Fix: fall back to
`new Date()` and write a webhook-diag row.
### L12. SIGTERM never releases Baileys leases
Shutdown ends sockets but not `releaseSystemLease`, so every deploy
stalls every channel up to the 45s lease TTL. Files:
`apps/worker/src/main.ts:61-71`;
`packages/core/src/services/baileys.ts:968-978`. Fix: release leases in
`shutdownBaileysChannels`.
### L13. Worker health endpoint is always 200
No scheduler/Baileys/outbox health check, no `unhandledRejection`
handler - a wedged runtime shows green. Files:
`apps/worker/src/main.ts:22-28,55-56`. Fix: 503 when ticks/heartbeat
are stale; log fatal on unhandled rejections.
### L14. Public media route weaknesses
No rate limit (DB-query amplification), `Content-Length` echoes the DB
byteSize instead of `data.length` (truncation on mismatch), no ETag.
Files: `apps/api/src/pages/api/media/[id].ts:31-44`. Fix: per-IP limit,
derive length from the buffer, add ETag.
### L15. Notification title badge never clears at zero
The effect returns early when total hits 0, leaving `(3)` stuck in the
tab title. Files:
`apps/dashboard/src/components/dashboard/notifications/notifications-context.tsx:263-268`.
Fix: clear the prefix in an else-branch.
### L16. Unbounded list/export queries
Campaigns list has no pagination (fakes `page: 1`), contacts export
loads the full table into memory for CSV, approvals list unbounded when
unresolved. Files:
`apps/dashboard/src/pages/api/dashboard/campaigns/index.ts:52`;
`contacts/export.ts:25`; `approvals/index.ts`. Fix: cap/paginate.
### L17. Knowledge totals via two full-table groupBy per request
Computing `total` scans every knowledge row twice per page load.
Files: `apps/dashboard/src/pages/api/dashboard/knowledge/index.ts:97-106`.
Fix: grouped count or `count({ distinct: groupId })`.
### L18. KPI report is a serial N+1
Per target: `await computeCurrentPeriod` + snapshots query in a loop.
Files: `apps/dashboard/src/pages/api/dashboard/kpi/report.ts:38-70`.
Fix: `Promise.all` over targets.
### L19. `roles/[id]` returns hardcoded `userCount: 0`
Files: `apps/dashboard/src/pages/api/dashboard/roles/[id].ts:105,145`.
Fix: real count or drop the field.
### L20. Campaign DELETE has no status guard
An ACTIVE campaign can be deleted mid-flight (cascades runs/messages);
PUT correctly requires pause first. Files:
`apps/dashboard/src/pages/api/dashboard/campaigns/[id].ts:129`. Fix:
refuse when ACTIVE.
### L21. SSE streams poll Postgres every 3s per tab, uncapped
A user with N tabs runs N pollers. Files:
`apps/dashboard/src/pages/api/dashboard/inbox/stream.ts`,
`notify-stream.ts`. Fix: cap concurrent streams per user; LISTEN/NOTIFY
later (see E8).
### L22. Baileys avatar fetch has no timeout
A hung CDN stalls the avatar callback indefinitely. Files:
`packages/core/src/services/baileys.ts:143-152`. Fix:
`AbortSignal.timeout(10_000)`.
### L23. Admin ops health probe counts any status < 500 as OK
A 404/401 shows green on the Operations page and the fleet pill.
Files: `apps/admin/src/pages/api/admin/operations.ts` (`ping`). Fix:
expect 2xx (or per-target expected status).
### L24. Full worker lease token sent to the browser
Only the first 8 chars are rendered, but the whole fencing token ships
to any admin's DevTools. Files:
`apps/admin/src/pages/api/admin/channels.ts:50`. Fix: return a prefix
only.
### L25. Admin API response cache survives sign-out
Module-level `responseCache` in the shared tab briefly shows the
previous operator's data to the next one. Files:
`apps/admin/src/lib/admin-api.ts`. Fix: clear the map on sign-out/401.
### L26. Admin audit writes fail silently
`auditAdminAction` failures only hit stdout; the destructive-op trail
can vanish unnoticed. Files: `apps/admin/src/lib/admin-auth.ts`. Fix:
counter/metric + surface on the Operations page.
### L27. Invoice period validation accepts `2026-99`
The regex allows month 00/99; `Date.UTC` rolls into wrong periods and
the unique constraint collides confusingly. Files:
`apps/admin/src/pages/api/admin/invoices.ts:16`. Fix:
`^\d{4}-(0[1-9]|1[0-2])$` (the llm-usage route already does this).
### L28. `apps/web` sitemap/robots use relative URLs
Both are invalid per spec, so the landing SEO asset is never crawled.
Files: `apps/web/public/sitemap.xml`, `robots.txt`. Fix: absolute URLs
from `NEXT_PUBLIC_SITE_URL`.
### L29. Landing hero video hotlinked to a third-party CloudFront
The hero dies when that object lapses; visitor IPs leak to an outside
party. Files: `apps/web/src/pages/index.tsx`. Fix: vendor the asset into
`public/`.
### L30. Login-throttle breadth + register throttle
Login limiter exists per-IP but the same shared helper is unused by
register (see M3) and the two Zod-login routes in api - single shared
gate helper is the fix; tracked here so the M2/M3 fixes land together.
(Consolidation note; no extra file.)

---

## ENHANCEMENT

### E1. Outbound idempotency infrastructure
Idempotency keys on outbound sends + a periodic reaper for stale
SENDING/PENDING rows (FAILED with reason "worker lost"). Closes M4/M5
permanently. Files: `packages/core/src/lib/outbox.ts`,
`OutboundMessage` schema, `/api/v1/messages`.
### E2. Refresh-token reuse detection
On presentation of an already-revoked token, revoke the whole descendant
family for that user (RFC 6819 reuse detection). Files:
`apps/api/src/pages/api/v1/auth/refresh.ts:75-90`; `RefreshToken` schema.
### E3. Cloud API non-image media ingestion
Documents/audio/video never reach the media pipeline (only `image.*`),
so the agent answers captions with no attachment stored. Files:
`packages/core/src/services/whatsapp.ts:43-67`;
`apps/api/.../webhooks/whatsapp.ts:234`. Fix: generalize the branch (as
Baileys already does) or store a `[document]` placeholder.
### E4. Audit failed API sends
`logAction` runs only on success; failed/timed-out sends leave no
trace. Files: `apps/api/src/pages/api/v1/messages.ts:242-262`. Fix:
`api.message_send_failed` action on the failure path.
### E5. Per-API-key tool ACL
API keys execute any tenant tool; JWT users get per-permission checks.
Optional per-key tool allowlists, read-only vs write keys. Files:
`apps/api/src/pages/api/v1/tools/[tool].ts:88-93`.
### E6. `fireForSilentConversations` windowed query
One `message.findFirst` per candidate (up to 100/scenario/minute) -
fold into a `DISTINCT ON` window query; also log the truncation on the
no-reply path like the scheduled path does. Files:
`packages/core/src/lib/scenario-engine.ts:1137-1144`.
### E7. Admin session lifetime bound
No `session.maxAge` on the highest-privilege realm (30-day default).
Files: `apps/admin` auth options. Fix: 8-12h maxAge (DB re-validation
already exists per request).
### E8. SSE -> Postgres LISTEN/NOTIFY
Replaces the 3s-per-tab polling with push semantics; removes the L21
capacity ceiling and cuts dashboard DB load. Files:
`apps/dashboard/src/pages/api/dashboard/inbox/stream.ts`,
`notify-stream.ts`, worker notification publisher.

---

## Verified clean (for the record)

Tenant scoping is session-derived across dashboard routes; secrets
masked on read paths; admin routes all `requireAdmin` with per-request
DB re-validation and distinct cookie/secret realm; approvals use an
atomic claim; invite seat-count uses an advisory lock; WhatsApp webhook
signature verified before processing; no `dangerouslySetInnerHTML` in app
code; no tracked secrets; no `as` casts in the audited hot paths; RLS
policies exist but are inert by design (owner-role connection) - tenant
isolation currently rests on query-level filters, which the audits
checked per route.
