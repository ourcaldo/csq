# Plan-Usage Enforcement Audit (2026-12-14)

Owner request 2026-12-14: verify that all actions are based on the plan -
when usage is full or the plan is inactive, usage must stop or be limited.
Audited on branch `monorepo` with three parallel explorations: usage
counting, enforcement gates, and plan/billing lifecycle. Static source
audit; no runtime repros at audit time.

**Status: audit closed.** Every finding was verified in the source and
fixed the same day (commits `0f1e3db` and `c086fb7`, deployed to worker,
api, dashboard and admin). The only open items are deliberate product
decisions listed at the end. This supersedes
`docs/report/2026-11-28-billing-enforcement-deep-dive.md`.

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

## Verdicts (after the fixes)

| Dimension | Verdict | Enforcement point |
|---|---|---|
| AI credits | ENFORCED, hard stop pre-LLM | agent-loop.ts (credit gate), scenario-engine.ts (run + per-node balance), credits.ts |
| MAU | ENFORCED (new customers stand down past the limit) | agent-loop.ts + `getMauStatus` in entitlements.ts |
| staffLimit | ENFORCED, race-safe, 0 = owner only | team/invite.ts, team/accept.ts |
| agentLimit | ENFORCED | dashboard agents/index.ts |
| channelLimit | ENFORCED at connect AND at Baileys pairing | channels/connect.ts + `enforceChannelLimit` in services/baileys.ts |
| mediaBytesLimit | ENFORCED at upload, inbound intake and avatar fetch, with self-serve recovery | media-quota.ts, inbox.ts, baileys.ts, dashboard media page |
| features (campaigns/scenarios/pipeline) | ENFORCED on pages, APIs, worker fire + deliver, tool gateway and approvals | feature-guard.ts, campaign-engine.ts, scenario-engine.ts, execute.ts, pipeline.ts |
| Tenant SUSPENDED | ENFORCED broadly | auth.ts, api-auth.ts, agent-loop, outbox drain, campaign/scenario engines |
| Overdue billing | ENFORCED with admin-configured grace | billing-overdue.ts + scheduler.ts tick |
| Admin visibility | ENFORCED | usage.ts + plans.tsx (limits, agents, media, Overdue chip), tenant profile (plan + stash) |

## Gaps found and their status

| # | Gap (severity at audit) | Status | Fix |
|---|---|---|---|
| 1 | channelLimit bypass via Baileys pairing (high) | **CLOSED** | `enforceChannelLimit` runs on socket open before CONNECTED; refused pairings audit `channel.limit_blocked` and close the socket (`0f1e3db`) |
| 2 | Tool gateway ignored feature entitlements (high) | **CLOSED** | `feature_disabled` outcome; gate in executeTool and executeApprovedAction (before the approval claim); `ensureInitialDeal` respects the pipeline feature (`0f1e3db`) |
| 3 | mediaBytesLimit deadlock: inbound bypassed but counted, no delete path (high) | **CLOSED** | Enforce at intake (inbox drops the image, avatar fetch skips) + owner-only Penyimpanan Media page with transactional delete and audit (`0f1e3db`, `c086fb7`) |
| 4 | graceDays dead config (medium) | **CLOSED** | `billing-overdue.ts` takes graceDays (default 7 preserved); the tick reads BillingSetting.graceDays; Financial label corrected (`0f1e3db`) |
| 5 | overduePlanId invisible (medium) | **CLOSED** | Amber notice on the tenant profile with the stashed plan name; Overdue chip in the consumption table (`0f1e3db`) |
| 6 | Scenario trigger rows created before the feature/credit gate (medium) | **CLOSED** | Gates run before run rows; dedup keys no longer swallowed; an advance tracks the remaining balance locally so it cannot overshoot (`0f1e3db`) |
| 7 | No deliver-time feature re-check for campaigns (medium) | **CLOSED** | Each run loop re-checks the feature and pauses with the same audit action (`0f1e3db`) |
| 8 | Credit edges: fail-open read, swallowed charge failure, no mid-advance re-check, guard/embeddings ungated (low) | PARTIAL, deliberate | Mid-advance re-check CLOSED; fail-open and telemetry-only guard/embeddings stay by design (documented trade-offs) |
| 9 | Admin usage lacked agentLimit/mediaBytesLimit/agent counts (low) | **CLOSED** | usage.ts + plans.tsx show real limits (Free fallback), agents and media used/limit (`0f1e3db`) |
| 10 | Suspended gaps: push notifications and Sheets sync keep running (low) | OPEN, accepted | Not part of this request; inbound is never dropped (PRD SEC-4) and these are read-only or staff-facing |
| 11 | Admin plan PATCH left overduePlanId stale (low) | **CLOSED** | PATCH clears the stash on manual assignment (`0f1e3db`) |

## MAU - decision and implementation

Decision (owner, 2026-12-14): enforce. Implementation (`c086fb7`): past
mauLimit the agent stands down for NEW unique customers this month, audited
once per conversation as `agent.mau_exhausted`; customers who already wrote
keep getting replies, so active conversations never go silent mid-month.
Two cheap queries per turn, fail-open on read errors like the credit gate.
Blocking inbound ingest would contradict PRD SEC-4 and was not chosen.

## Media policy - decision and implementation

Decision: enforce at intake and provide recovery. Over quota, inbound
customer media is dropped (text keeps flowing) and avatar fetches skip, so
the meter can no longer be pushed further from an unblockable path. The new
owner-only settings section Penyimpanan Media lists assets largest-first
with a live quota bar and deletes one asset at a time: message and contact
references are cleared and the asset removed in one transaction, audited as
`media.delete`; the active logo is refused there (its own flow under Umum).
A tenant at quota can now recover without an admin DB purge.

## Verification

- tsc across all five workspaces, lint and `check:encoding` pass.
- Runnable graceDays math check passes (default 7 and a configured 3).
- All four services deployed on `0f1e3db`; worker and dashboard deployed on
  `c086fb7`; smoke checks pass (api health 200, dashboard/admin login 200,
  media page auth-gated, media API 401 unauthenticated).
- Not run: the full `self-check-billing` DB script - it needs the app-role
  DATABASE_URL, which this machine does not have. Blocker, not a skip.
- Not reproduced at runtime: the Baileys limit refusal and the tool-gateway
  403 (code-path verified only; both need a live tenant in the situation).

## Remaining open items (deliberate)

1. Cloud API connect keeps its check-then-create shape; the race needs two
   simultaneous connects to matter. Optional hardening.
2. Suspended tenants still receive staff web-push notifications and keep
   Sheets sync running (gap 10).
3. Credit fail-open policy stays: a billing read outage lets turns proceed
   (audited); guard and embedding LLM calls remain ungated telemetry.

Next review trigger: before the Polar billing merge goes live, re-run this
audit against the production branch and the real payment flow.
