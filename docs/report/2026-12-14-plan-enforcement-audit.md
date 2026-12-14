# Plan-Usage Enforcement Audit (2026-12-14)

Owner request 2026-12-14: verify that all actions are based on the plan -
when usage is full or the plan is inactive, usage must stop or be limited.
Audited on branch `monorepo` with three parallel explorations: usage
counting, enforcement gates, and plan/billing lifecycle. Static source
audit; no runtime repros. This supersedes
`docs/report/2026-11-28-billing-enforcement-deep-dive.md` (two of its
findings were already fixed 2026-11-28/29: the scenario credit stop and the
agentLimit gate).

## How usage is counted

- Only **AI credits** are stored (AiCreditUsage ledger rows: 1 credit per
  agent turn, 1 per executed scenario module node; idempotent by
  (tenantId, source, refId)). Everything else is computed live per read:
  MAU = distinct inbound Conversation.customerPhone this month; media =
  lifetime MediaAsset.byteSize sum; staff/channels/agents = live COUNTs.
- Shared read path: `packages/core/src/lib/entitlements.ts`
  (`getTenantEntitlements` + `getTenantUsage`, Free fallback
  `FREE_ENTITLEMENTS`: 250 credits, 100 MAU, 0 staff, 1 channel, 1 agent,
  500 MB). Billing month = first day of current UTC month everywhere.
- `LlmUsage` is cost telemetry only; no limit check reads it.

## Verdicts

| Dimension | Verdict | Enforcement point |
|---|---|---|
| AI credits | ENFORCED (hard stop pre-LLM) | agent-loop.ts:144-186, scenario-engine.ts:306-327, credits.ts |
| staffLimit | ENFORCED (race-safe, 0 = owner only) | team/invite.ts:122-171, team/accept.ts:93-125 |
| agentLimit | ENFORCED | dashboard agents/index.ts:73-85 |
| channelLimit | **PARTIAL - Baileys bypass** | channels/connect.ts:164-181 only at connect; baileys.ts:694-703 pairs with no re-check |
| mediaBytesLimit | **PARTIAL - inbound bypass** | 5 upload routes gated via media-quota.ts; inbox.ts:420 + baileys.ts:233 avatar fetch ungated but still counted |
| features (campaigns/scenarios/pipeline) | PARTIAL | dashboard/API/worker fire paths gated; tool gateway unguarded (below) |
| Tenant SUSPENDED | ENFORCED broadly | auth.ts, api-auth.ts, agent-loop, outbox drain, campaign/scenario engines |
| Overdue billing | PARTIAL | daily 01:00 UTC tick downgrades to Free, restores on payment (scheduler.ts:408-513) |
| MAU | NOT ENFORCED (meter only, PRD 14 design) | display in admin usage + dashboard quota UI only |

## Gaps, ranked

1. **channelLimit bypass via Baileys (high).** Baileys channels are created
   DISCONNECTED, so the connect-time check never sees them; the worker
   flips them to CONNECTED on QR/code pairing with no limit re-check
   (baileys.ts:694-703). A Free tenant can pair unlimited Baileys numbers.
   Cloud API connect is also a check-then-create race (minor).
2. **Tool gateway ignores feature entitlements (high).** `deal.setStage`
   (packages/core/src/tools/deal.ts), tool execution (execute.ts) and
   `/api/v1/tools/[tool]` have no pipeline-feature check. A Free-plan tenant
   whose agent has deal.setStage enabled can create and move pipeline deals
   through chat or the API. Inbound auto-deal creation (`ensureInitialDeal`,
   inbox.ts:81) also runs for every Free-tier inbound conversation.
3. **mediaBytesLimit deadlock (high).** Inbound customer media and avatar
   fetches bypass the quota check but still count toward it
   (inbox.ts:420-428, baileys.ts:233). A tenant's customers can push it past
   the limit, after which every upload 403s forever; there is no delete API
   to reclaim space.
4. **graceDays is dead config (medium).** The admin Financial page edits
   BillingSetting.graceDays, but the overdue tick hardcodes
   OVERDUE_GRACE_DAYS = 7 (billing-overdue.ts:6). The admin control does
   nothing, and its label claims an auto-suspension that does not exist.
5. **overduePlanId is invisible (medium).** Written by the tick, read by
   nobody. The admin tenant profile and usage table cannot show that a
   tenant is downgraded and what plan it had.
6. Scenario trigger rows are created before the feature/credit check
   (scenario-engine.ts:126-185): downgraded or creditless tenants accrue
   doomed RUNNING -> FAILED runs and consume the trigger dedup key.
7. No deliver-time feature re-check for campaigns: rows queued before a
   downgrade still deliver until the next fire pauses the campaign.
8. Credit edges (low, deliberate trade-offs): ledger read failure fails
   open; charge failure is swallowed; one scenario advance can charge up to
   200 module credits without re-reading the balance; guard and embedding
   LLM calls are never credit-gated or charged.
9. Admin usage endpoint does not report agentLimit/mediaBytesLimit or agent
   counts (usage.ts:27-40 selects only name/aiCredits/mau/staff/channel).
10. Suspended-tenant gaps (low): web-push notifications still fire for
    suspended tenants' staff; sheets sync keeps running for suspended
    tenants.
11. Admin plan PATCH does not clear overduePlanId when a fresh plan is
    assigned mid-overdue; the stash lingers until the tick's cleanup path.

## MAU - open product decision

mauLimit is metered, never enforced (PRD 14 design). If the owner wants
enforcement, the natural point is the agent reply path: beyond the monthly
limit the agent stands down for NEW unique customers while existing
conversations keep working - matching the credit-stop pattern. Blocking
inbound ingest instead would contradict PRD SEC-4 (inbound is never
dropped).

## Recommended fixes (P1 first)

1. Re-check channelLimit in the worker at Baileys pair time; add a
   transactional check to Cloud API connect.
2. Feature-gate the tool gateway: `deal.setStage` and any other
   feature-adjacent tool resolve entitlements before execution; make
   `ensureInitialDeal` respect the pipeline feature.
3. Decide inbound-media policy: either exempt inbound media from the quota
   meter, or enforce-and-evict at intake; either way add a delete path so a
   stuck tenant can recover.
4. Wire BillingSetting.graceDays into billing-overdue.ts (replace the
   hardcoded 7) and correct the admin label; surface overduePlanId in the
   admin tenant profile and usage table.
5. Move the scenario trigger gate before run-row creation.
6. Re-check campaign feature per delivery batch.
7. Add agentLimit/mediaBytesLimit + agent counts to the admin usage table.

## Implementation (2026-12-14, same day)

Items 1, 2, 4, 5, 6, 7 implemented plus the smaller items; item 3 was
resolved as enforce-at-intake (see below). Detail:

- Baileys pair-time channel gate: `enforceChannelLimit` in
  services/baileys.ts, called on socket open before CONNECTED is written;
  refused pairings audit `channel.limit_blocked` and close the socket.
  Cloud API connect is unchanged (check-then-create race left as is).
- Tool gateway: new `feature_disabled` ExecuteOutcome; the gate
  (TOOL_FEATURE_GATE: deal -> pipeline) runs in executeTool, in
  executeApprovedAction before the approval claim (a downgrade does not burn
  the approval), and is serialized to the model / mapped to 403 in
  /api/v1/tools. `ensureInitialDeal` skips silently without the pipeline
  feature.
- Inbound media now enforces the quota at intake (inbox.ts drops the image,
  text flows on, console-warned); avatar fetch skips when the quota is full.
  No delete API yet - the recovery gap remains open.
- graceDays: billing-overdue.ts takes a graceDays parameter
  (default 7 preserved); the tick reads BillingSetting.graceDays; the
  financial.tsx label no longer claims an auto-suspension.
- overduePlanId: shown on the admin tenant profile (amber notice with the
  stashed plan name) and as an Overdue chip in the consumption table; the
  admin plan PATCH clears the stash on manual assignment.
- Scenario triggers check feature + credits before creating run rows (the
  dedupKey is no longer swallowed); advances track the remaining balance
  locally so one run can no longer overshoot the limit by ~200 nodes.
- Campaign delivery re-checks the feature per run loop and pauses with the
  same audit action as fire-time.
- Admin usage table shows real limits (Free fallback for planless tenants),
  agent counts, media limits and the overdue chip.

Verification: tsc across all workspaces, lint, encoding, and a runnable
graceDays math check pass. The full self-check-billing script needs the app
DB role credentials, which this machine does not have - not run. MAU stays
meter-only pending the owner's product decision.
