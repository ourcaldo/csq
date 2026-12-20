# 13. Platform Admin Console (owner decision 2026-11-08)

This is the SaaS-operator section that PRD file 04 and the enterprise plan
required before `apps/admin` could be built. It defines the operator
console for THIS installation's multi-tenancy (the in-scope "logical
multi-business support"), not fleet management across installations and
not billing - subscription/payment processing stays out of scope
(file 04) until an explicit later decision.

## Who it is for

The platform operator: the person running this ATTCos installation. Admin
users are a SEPARATE realm from tenant users - a dedicated `AdminUser`
table, its own login, its own session. A tenant credential can never
reach an admin route and vice versa. The first admin is created by CLI
(`admin:create` script); further admins are invited from the console.

Amendment 2026-11-13 (owner direction): the console UI is in ENGLISH -
all operator-facing copy (pages, dialogs, buttons, empty states, API
error messages surfaced in the console). Indonesian is reserved for
tenant-facing surfaces (the tenant app and emails sent to tenant
users). The Operations health panel is a tile grid, not a table
(same request).

## v1 menus

1. **Ringkasan (Overview)** - platform KPIs: tenants (total / active /
   suspended), users, conversation + message volume (24h / 7d), channels
   by status, outbox depth + recent failures, command queue, tick
   freshness, lease states. This is the operations VIEW - the alerting
   half of deferred item 6 remains its own cutover-triggered bundle.
2. **Tenant** - list (search, status filter, health indicators), read-only
   detail drill-down (users, agents, channels, campaigns, data sources,
   media usage), create tenant (provisions the tenant + its owner user),
   suspend / activate with the semantics below. Amendment 2026-11-11
   (owner request): the detail page also carries platform actions -
   per-user password reset (new password emailed with the credentials
   when a provider exists; audit-logged, password never logged) and
   tenant deletion (channels first asked to disconnect via ChannelCommand
   with a bounded wait, then the tenant row deletes and every table
   cascades; typed-name confirmation in the UI; snapshot of counts in the
   admin audit before the cascade).
3. **Saluran (Channel fleet)** - every channel across tenants with
   session status and lease holder; operator actions reuse the existing
   machinery: force-reconnect and disconnect are ChannelCommand rows the
   worker already executes.
4. **Operasional (Operations)** - SystemLock view (all leases with age),
   the OutboundMessage queue with a requeue action for FAILED sends,
   the ChannelCommand queue, per-source Sheets-sync freshness.
   Amendment 2026-11-13 (owner request): the page is refocused on system
   health. New sections: live reachability and latency of every service
   (dashboard, API, worker; targets overridable via SYSTEM_HEALTH_TARGETS)
   plus the database (timed SELECT 1) and the worker runtime heartbeat
   lock; and the AI reply-time SLA - seconds from the customer's last
   inbound message to the agent reply, avg and p95 over the newest 500
   replies per window (24h and 7d). The operational queues stay (outbox
   stats, FAILED messages with retry, locks). The ChannelCommand list and
   the Sheets-sync freshness sections were removed from this page per the
   same request - the underlying machinery and tables are unchanged.
5. **Audit** - the global (cross-tenant) AuditLog with filters, plus the
   AdminActionLog of operator actions. Amendment 2026-11-13 (owner
   request): the console also has a Guardrail page - a purpose-built view
   of the guard.pre_block / guard.post_flag rows the decision-model guard
   layer writes (PRD 03 amendment 2026-11-13): verdict badge (rejected /
   would-reject / flagged / retried), guard mode, and the raw
   probabilities per flag, filterable by type (pre/post) and date - the
   shadow-mode tuning view before GUARD_MODE flips to enforce.
6. **Kunci API (API keys)** - cross-tenant key list + revoke. Deferred
   item 3 lands here (the tenant-side mint routes already exist).
7. **Admin** - invite and remove operator accounts.
8. **Paket & Penggunaan (Plans & Usage)** - plan list/create/edit,
   per-tenant plan assignment, and the monthly usage table against plan
   limits with over-limit badges (see the monetization section below).
9. **Email (platform SMTP)** - amendment 2026-11-10 (owner request): the
   admin console configures a platform SMTP (host/port/secure/username/
   password/sender, masked GET, audit-logged, secret never leaves the
   server; stored on the BillingSetting singleton). Precedence: a tenant's
   own email provider always wins; every tenant without one falls back to
   the platform SMTP for staff invites, scenario Email nodes, and test
   sends. The tenant Settings page shows a hint when the fallback is
   active.

## Suspension semantics (the core product decision)

New `TenantStatus` enum (`ACTIVE` default, `SUSPENDED`):

- **Suspended**: tenant users are locked out (they can still authenticate,
  but every SSR page redirects to `/suspended` and the BFF returns 401 - a
  clear error, never a broken dashboard), the agent loop stands down (no LLM
  turns), the API token realm locks (keys and JWTs stop authenticating;
  token mint returns `TENANT_SUSPENDED`), and scheduled campaigns pause
  automatically (marked autoPaused so activation resumes exactly those).
  Dated amendment 2026-11-09 (PRD 16 SEC-4): Baileys sockets STAY connected
  while suspended - "disconnect sockets" contradicted "inbound still
  ingested" (a disconnected socket cannot ingest), and disconnect is a
  full logout that would force a QR re-scan on reactivation. The resolved
  semantics: sockets stay up so inbound WhatsApp messages are STILL ingested
  - data is never lost, the agent simply does not answer; all outbound
  sends and LLM turns are suppressed by `tenantActive()` guards in the
  worker engines.
- **Activated**: everything above reverses without a QR re-scan; auto-paused
  campaigns resume.
- Every lifecycle action writes an AdminActionLog row (actor, target,
  before/after).

## Plans, billing, and quotas

The package catalog, entitlement model, metering, invoices, plan requests,
and quota enforcement are specified in `14-plans-billing-quotas.md`. The
console owns the operator side: the plan editor on `/admin/plans` and
billing on `/admin/billing`. The tenant side owns `/dashboard/plan`. Do not
duplicate the commercial rules here.

## Architecture and standardization

- `apps/admin`: Next.js Pages Router, UI + BFF - built on `@attcos/ui` (the
  shared package MUST be extracted first: the approved PRD 12 plan is
  Phase 0 of the admin plan - the admin console is its third consumer and
  must not clone a single component). **Amended 2026-11-08 (owner
  direction): the console has its own "Ledger" visual direction** - warm
  paper, hairline rules, mono numerals, one signal color - ported from
  the approved reference at `docs/assets/admin-console-reference`. It
  shares primitives and tokens with the tenant dashboard but not its
  card-heavy layout: the console is a dense operator ledger, the
  dashboard is a product UI.
- Admin data access lives IN `apps/admin` (platform-scoped queries over
  `@attcos/core/lib/db`), deliberately NOT in core - tenant apps must never
  be able to import operator functions. Only cross-service domain rules
  (the suspension stand-down the worker must enforce) live in core.
- Platform tables (`AdminUser`, `AdminActionLog`) carry NO tenantId and
  are the documented exception to the every-table-has-tenant_id rule.
- Deployed as its own Render service (`csq-admin`): DB pair + its own
  NEXTAUTH_URL/SECRET + Node version. No LLM env, no WhatsApp env, no
  socket ownership - the admin console never holds a session.
- Admin writes are limited to: tenant lifecycle (create / suspend /
  activate), channel commands, outbox retries, key revocation, operator
  invites. Everything else is read-only.

## Explicitly deferred beyond v1

Payment gateway, subscriptions, auto-invoicing and dunning (Stage 3),
impersonation ("login as tenant", needs its own audited design),
announcement broadcasting, and anything across multiple installations.
Quota enforcement and manual invoicing shipped with PRD 14 and are no
longer deferred (amended 2026-11-09).

## Execution

Phased plan, each phase deployable, gates identical to every prior phase:
`docs/plans/2026-11-08-admin-console-plan.md`. Phase 0 is the approved
shared-UI extraction. Deployment adds a fourth Render service - a third
cost line the owner accepts by approving this PRD.
