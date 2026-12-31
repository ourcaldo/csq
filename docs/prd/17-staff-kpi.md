# 17. Staff KPI & Performance Report (owner request 2026-11-10)

Status: **APPROVED 2026-11-10 ("Okay continue") - implemented 2026-11-10.**
Implementation record: Phases 0-6 of
`docs/plans/2026-11-10-staff-kpi-plan.md` shipped on `monorepo`
(Phase 0 reply-as-takeover `317a344`; KPI core, schema, APIs, page, and
scheduler tick in the follow-up commits). Verification: `npm run check:kpi`
period-math asserts (Jakarta day/week/two-week/month + ISO-year edge),
typecheck, all builds, encoding gate; snapshot closing is idempotent and
runs daily at 00:10 Jakarta plus a boot catch-up in the worker.

The tenant OWNER defines performance KPIs for the staff they add, and for
the tenant as a whole, over day / week / 2-week / month periods. The
system measures actuals from data it already records, reports progress for
the current period, and keeps a per-period history (Nov, Oct, ...) so
performance is comparable over time.

## 17.1 What is being measured

The tenant's work is already fully recorded: every Message row (direction,
senderType, senderUserId, createdAt), every Order row (createdAt), and every
pipeline stage move (DealStageHistory, with movedByUserId for human moves and
movedByAgentId for AI moves). KPIs are computed from these records. Nothing is
self-reported by staff.

Four metrics:

| Metric | Tenant scope | Staff scope | Definition |
|---|---|---|---|
| `ORDERS` | yes | **not offered** | Count of Order rows created in the period. |
| `DEALS_WON` | yes | yes | Count of pipeline moves into a WON-kind stage in the period. Staff scope: only moves made by that user (`movedByUserId`). |
| `FIRST_RESPONSE` | yes | yes | Measurement metric (amendment 2026-12-31, owner direction): config is ONLY the period + an SLA threshold in minutes. The response clock starts when a lead/conversation is assigned to a human agent. The value is the DERIVED share of chats assigned to a human in the period whose first human reply after assignment is within the SLA (answered assigned chats / chats assigned to a human), plus the average latency as context. No percentage target is configured - numeric targets exist only for ORDERS and DEALS_WON (owner direction: "target angka hanya untuk pesanan dan deal"). No achieved/progress state. |
| `REPLIES` | yes | yes | Count of UNIQUE conversations that received at least one human reply in the period (amendment 2026-11-10: it previously counted every message; "balas 50 chat" means 50 chats, not 50 messages in one chat). Staff scope: chats that user replied in. |

Decisions baked in (veto in review if wrong):

1. **No per-staff ORDERS KPI.** Orders are created by the AI tool only in
   AI-handled chats (the agent stands down when a human owns the
   conversation), so "the staff member handling the chat at order time" is
   always empty. Any per-staff order attribution would be fiction. The honest
   per-staff "closed" metric is `DEALS_WON` (the staff member moved the deal
   to a WON stage). Orders remain a tenant-wide metric.
2. **`FIRST_RESPONSE` is measurement-only** (amended 2026-11-10 after owner
   review of the first build; it originally configured a percentage target).
   The percentage is derived from answered chats / incoming chats over the
   whole period. Configurable numeric targets exist only for ORDERS and
   DEALS_WON.
3. **Only human activity counts for staff KPIs.** AI replies, AI orders, and
   AI stage moves never credit a staff member. Tenant-scope totals include
   AI work (a tenant KPI measures the business, a staff KPI measures the
   human).
4. **Only chats assigned to a human count for `FIRST_RESPONSE`.** Unassigned
   and AI-handled chats are invisible. Staff scope counts assignments to that
   staff member; tenant scope counts all human assignments. Assigned chats
   with no human reply remain in the denominator as unanswered.
5. **The response clock starts at human assignment (amendment 2026-12-31,
   owner direction).** FIRST_RESPONSE measures assignment -> first human reply
   after assignment, not inbound arrival -> reply. Assignment events come from
   `AuditLog` (`conversation.assign`, `conversation.handoff`,
   `conversation.agent_error_handoff`); one earliest assignment per
   conversation in the period is used. Staff scope accepts phone-sent human
   replies with no `senderUserId` as the assigned human's response, but does
   not credit a reply from a different identified staff user. This supersedes
   the 2026-11-18 note that keyed the metric on the human reply itself.

## 17.2 KPI targets (configuration)

One `KpiTarget` row per KPI:

- `scope`: `TENANT` or `USER` (staff member of this tenant).
- `metric`: `ORDERS` | `DEALS_WON` | `FIRST_RESPONSE` | `REPLIES`.
- `period`: `DAY` | `WEEK` | `TWO_WEEK` | `MONTH`.
- `thresholdMinutes`: for `FIRST_RESPONSE` only.
- `targetValue`: number - the count target, or the percent target (0-100) for
  `FIRST_RESPONSE`.
- `active`: boolean. Deactivating hides a KPI from the report; it never
  deletes history.

Rules:

- OWNER-only: only the tenant OWNER creates, edits, deactivates KPIs.
- **Three apply-to modes** (amendment 2026-11-10, owner review): `TENANT`
  (one tenant-wide KPI), `ONE_STAFF` (one specific member), and
  `ALL_STAFF` - one KPI row per current team member, created in a single
  action, each tracked and reported individually. The report can be
  filtered by staff name. Members who join later are not back-applied
  (create a ONE_STAFF KPI or re-run ALL_STAFF after deactivating the old
  ones).
- Max 5 active KPI targets per holder (the tenant, or each staff member).
  The create/update API enforces the cap; an ALL_STAFF creation fails
  whole (no partial batch) if any member is at the cap.
- `DEALS_WON` requires the pipeline feature (plan-gated); the API rejects it
  for tenants without the entitlement.
- No plan gating of the KPI feature itself in v1 (all plans). Revisit as a
  differentiator later.

## 17.3 Periods

Calendar periods computed in **Asia/Jakarta (WIB)** - the operating timezone
of the target market; UTC would shift "per day" by 7 hours:

- `DAY`: calendar day.
- `WEEK`: Monday-Sunday.
- `TWO_WEEK`: 1st-14th and 15th-end of month.
- `MONTH`: calendar month.

`periodStart`/`periodEnd` are stored as UTC instants; `periodKey` is a
sortable string per type (day `2026-11-10`, week `2026-W45`, two-week
`2026-11-H1/H2`, month `2026-11`). All snapshots of one target share the
format, so string order equals chronological order.

## 17.4 History (snapshots)

Owner decision 2026-11-10: history is in scope, not deferred.

- At each period close, the worker writes one `KpiSnapshot` row per active
  KpiTarget: actual value, the target value as it was then (denormalized -
  later target edits never rewrite history), achieved flag, and the metric
  parameters needed to interpret it (threshold, counts checked).
- Snapshot writing is an idempotent upsert on (target, periodKey): a missed
  tick, a deploy gap, or worker downtime is healed by the next run. First run
  backfills up to 12 prior periods from raw data, so a tenant that starts
  using KPIs in November sees Oct, Sep, ... immediately.
- Deleting a KPI target is not possible; deactivation keeps its snapshots.
- The current period is NEVER snapshotted - it is computed live so the report
  always reflects the moment, and the snapshot at close is authoritative.

## 17.5 Report

A `/dashboard/kpi` page, OWNER-only:

- Per active KPI: current-period actual vs target, progress percent, status
  (achieved / on track / behind), and days left in the period.
- History (amendment 2026-12-31, owner direction): not shown on the KPI
  page by default. A `Riwayat Periode` button opens a separate
  `/dashboard/kpi/riwayat` page with a paginated table of all closed-period
  snapshots for the tenant (newest first, including inactive targets).
  Filterable by metric, period type, scope/staff, and date range
  (periods overlapping the selected Jakarta calendar dates). Columns:
  period, metric, scope, actual, target/SLA, status.
- KPI management lives on the same page (create, edit target, deactivate).

## 17.6 Security

- Both new tables carry `tenantId` from day one; all queries are
  tenant-scoped and RLS policies ship in the migration (PRD 16 SEC-1
  pattern).
- All KPI APIs are OWNER-role-gated and Zod-validated at the boundary.
- KPIs never expose message content - only counts and latencies.

## 17.7 Out of scope v1

- Staff seeing their own KPIs (self-view dashboard).
- KPI alerts / notifications when a staff member is behind.
- CSV export, cross-tenant benchmarking, editable snapshots.
- Per-staff order attribution (see 17.1 decision 1).
- Target-value history edits: changing a target affects the current period
  forward; closed-period snapshots keep their own copy.
