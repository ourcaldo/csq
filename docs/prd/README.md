# PRD - Document Set

The product requirements live as focused documents, one per concern - not
one monolithic file. Split from the original single PRD on 2026-11-08 at
the owner's direction; content moved unchanged (line-exact), so old
section references like "PRD 23C" remain valid - the numbers are kept in
the file contents and names.

## Reading order

| File | Old sections | What it holds | Status |
|---|---|---|---|
| `01-product-foundation.md` | 1-7 | Vision, users, multi-business model, agent model, business context | Historical MVP spec + live constraints |
| `02-data-and-capabilities.md` | 8-13 | Data sources, capability model, read vs write, write ops, data authority | Live |
| `03-agent-dashboard-tools-security.md` | 14-18 | CS agent behavior, dashboard, approvals, tool architecture, security requirements | Live |
| `04-mvp-scope.md` | 19, 20, 20A | HackFest MVP scope, explicitly out of scope, marketing pages | Live (scope governs until a section is superseded) |
| `05-demo-metrics-deployment.md` | 21, 22, 22A | Demo script, success metrics, self-hosted deployment model | Live |
| `06-technical-architecture.md` | 23, 23A | Architecture decisions, technology stack | Live; some single-process statements superseded by 08 |
| `07-project-structure-monorepo.md` | 23B | Monorepo escalation (23B.0) + scaffolding plan | Live |
| `08-enterprise-architecture.md` | 23C | Service topology, token realms, resilience isolation | Live - governs current architecture |
| `09-deferred-items.md` | 23D | Deferred engineering items register (all items done; multi-channel PENDING) | Live - no DEFERRED items remain |
| `10-positioning-future.md` | 24-29 | Differentiation, principles, future expansion | Live |
| `11-campaigns-classification.md` | 30 | Contact classification + campaigns feature PRD | Live |
| `12-shared-ui-package.md` | new | The `@attcos/ui` shared design-system package - what is shared, what stays app-local | Live - extraction and adoption cleanup done 2026-11-09 |
| `13-admin-console.md` | new | The SaaS-operator section: platform admin console - menus, suspension semantics, separate auth realm, deferred-beyond-v1 list | Live - console deployed; deferred list updated 2026-11-09 |
| `14-plans-billing-quotas.md` | new | Packages, billing, quotas: entitlements, credit ledger, MAU, invoices, plan requests, tenant Paket & Kuota | Live - amendment 2026-11-28 (Free tier, hard stops, overdue downgrade) implemented and verified on the clone |
| `15-multi-channel.md` | new | Multiple WhatsApp channels per tenant: channel identity, connect flow, webhook routing, inbox, limits | Pending - not scheduled |
| `16-completeness-remediation.md` | new | Remaining audit gaps outside PRD 15: security, correctness, missing features, admin, billing, operations, docs | Live - approved 2026-11-09; implementation tracked by item IDs |
| `17-staff-kpi.md` | new | Staff and tenant KPIs: metrics, targets, periods, snapshot history, report | Live - approved and implemented 2026-11-10 |
| `24-outbound-messaging-api.md` | new | Outbound messaging API: `POST /api/v1/messages` - text / image / image+caption sends from tenant systems, CRM-dashboard behavior, 24h window rule | Live - approved and implemented 2026-11-15 |
| `25-pipeline-management-api.md` | new | Pipeline management API: list/move/create deals under `/api/v1/pipeline/*` for tenant systems, same core pipeline logic as the dashboard | Live - approved and implemented 2026-11-17 |
| `26-scenario-module-additions.md` | new | Scenario additions: ON_HANDOFF trigger, Send-node destination override, inbox template picker | Live - approved and implemented 2026-11-18 |
| `27-contact-profile-photos.md` | new | Contact WhatsApp profile photos: MediaAsset-backed avatars, Baileys-only fetch on first inbound + bounded backfill, inbox/contacts UI | Live - approved 2026-11-19 |
| `28-channel-ux-and-fixes.md` | new | Inbox channel selector (pills + composer chip + remembered override + AI routing rule), pipeline auto-refresh, campaign edit data loss, campaign auto-pause + resend failed, collapsible sidebar, team invite fixes + management | Pending - approved direction for Part A; priority order set |
| `29-tenant-roles-and-channel-access.md` | new | Tenant custom roles: permission catalog, Baca/Edit/Penuh presets + editable matrix, seeded defaults (Akses Penuh, Admin Chat full-power), per-channel access grants (LIHAT/KIRIM/KELOLA incl. QR-scan power), channel CRUD permissions, thread-per-channel identity, pipeline one-card-per-customer | Final - all 6 decisions resolved 2026-11-23 |
| `30-inbox-browser-notifications.md` | new | Browser notifications for inbound customer messages: tenant-wide SSE (foreground) + Web Push with service worker (closed browser), per-user scope (semua default / ditugaskan / nonaktif), channel-access filtering, click-to-open, title badge, OS default sound | Live - implemented and live-verified 2026-11-24 |
| `31-pengetahuan-categories-and-faq-pairs.md` | new | Pengetahuan: Kategori on every entry (fixed vocabulary) and FAQ entries holding multiple Q&A pairs (rows-per-pair with groupId so retrieval stays per-pair), plus the approved full-page composer layout | Live - implemented and live-verified 2026-11-25 |
| `32-product-types-and-categories.md` | new | Product types (Fisik, Digital, Downloadable, Course/Program) with type-driven fields, tenant-defined categories, and one quantity mechanism: Inventory holds both stok (PHYSICAL) and kuota (COURSE); digital types are untracked | Live - implemented and live-verified 2026-11-26 |
| `33-llm-usage-and-cost-tracking.md` | new | LLM usage and cost: per-call token capture (agent turns, scenario AI, embeddings, guard), operator-entered USD model prices with daily USD/IDR FX snapshots, cost in USD and IDR per call, and admin visibility (LLM Usage page, Overview tiles, Plans column) | Live - implemented and verified 2026-11-27 |
| `34-baileys-pairing-reliability.md` | new | Baileys pairing: extend the QR window (`qrTimeout` 120s) and add the phone-number pairing code as a second linking method (8-char code, regenerate, same per-channel KELOLA gate) | Live - implemented and accepted 2026-12-03: real pairing via code, 34s code-to-connected (`ea539ed`, `46c6ebb`, `e019bce`) |
| `35-scenario-interactive-menu.md` | new | Scenario Menu node: WABA Official interactive list/buttons, inbound choice resume, branching to specific human agents; Baileys numbered fallback; 24h window and RLS rules | Live - implemented 2026-12-31 |
| `36-scenario-channel-scope.md` | new | Scenario channel scope: optional `Scenario.channelId` selector and engine filtering so a scenario can be limited to one WhatsApp channel | Live - implemented 2027-01-02 |

Companion working documents (plans, registers, status) stay in `docs/`
with date prefixes, e.g. `docs/plans/2026-11-08-enterprise-architecture-plan.md`.

## Conventions

- A new product decision gets either its own focused file here, or a
  dated amendment inside the file it concerns - never a new dump.
- Superseded statements are marked in place with dated notes, never
  silently rewritten.
- The changelog (`Changelogs.md`) records releases; this set records the
  product. Do not mix the two.
