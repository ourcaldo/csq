# 35. Polar Payments (owner request 2026-12-13)

Status: **production mode live 2026-12-13** on branch `polar-payments`
(forked from `monorepo` `94ce604` at the owner's request; merged into
`monorepo` only on approval). Verified cycle on the csq-polar test stack:
hosted checkout paid -> webhook signature accepted -> plan activated ->
PolarSubscription + PAID invoice + audit written. Sandbox catalog (Basic /
Enterprise, IDR monthly recurring) created via the Polar API and mapped to
the plans; `POLAR_WEBHOOK_SECRET` was the one missing piece (403s by design
until set). Remaining: owner UX pass on cancel/portal, then merge decision.

Production switch (2026-12-13, owner request): both polar services now run
`POLAR_MODE=production` with the production OAT and the production webhook
endpoint secret (`https://csq-polar-api.onrender.com/api/webhooks/polar`,
format raw, all subscription events). Production org default currency moved
USD -> IDR to mirror sandbox; catalog created there (Basic Rp 500.000,
Enterprise Rp 1.000.000, Starter Rp 276.000 = 15 USD at 18.408 on that day)
and the Plan rows remapped to the production product ids. Sandbox artifacts
(fake subscription rows, fake PAID invoice) deleted; tenants back to Free.

Entitlement bug found during the switch and fixed (`7615c73`):
`checkout.created` payloads share id/status/product with subscription events
(status `open`), so the schema matched them and the handler activated a plan
the moment a checkout OPENED, payment or not. The event schema now requires
`type` to start with `subscription.`; non-subscription events are
acknowledged and ignored. Self-check covers both directions (8/8). Verified
live in production: checkout URL host `polar.sh`, no DB write on checkout
open, unsigned POST still 403.

Owner decisions (2026-12-13):

1. Polar account exists; the integration runs in **sandbox or production
   selected by env** (`POLAR_MODE`), with separate tokens per environment
   (Polar's own rule).
2. Mode: **recurring subscriptions**.
3. Coverage: **all plans go through Polar** (Free is the no-subscription
   state; every paid plan is a Polar product).
4. Flow: Polar-hosted checkout redirect; webhook activates the plan.

## Research (2026-12-13, Polar docs via Context7 /websites/polar_sh and
/enesgules/polar)

- Base URLs: production `https://api.polar.sh/v1`, sandbox
  `https://sandbox-api.polar.sh/v1`. Tokens are per-environment; a production
  token cannot call sandbox and vice versa. `POLAR_MODE` therefore selects
  BOTH the base URL and which token is valid.
- Auth: Organization Access Token (OAT) as `Authorization: Bearer`.
- Checkout: `POST /v1/checkouts/` with `products` (list of product ids),
  `external_customer_id`, `customer_email`, `success_url`; checkout metadata
  is copied onto the resulting subscription. Response carries a hosted
  checkout `url` the tenant is redirected to.
- Subscriptions: `PATCH /v1/subscriptions/{id}` with `cancel_at_period_end`
  (true = cancel at period end, false = uncancel).
- Customer portal: `POST /v1/customer-sessions/` returns a hosted portal URL
  (manage card, invoices, cancel) for the customer.
- Webhooks: Standard Webhooks spec (`webhook-id`, `webhook-timestamp`,
  `webhook-signature` headers, HMAC-SHA256 with the `whsec_` secret; Polar
  also accepts a legacy base64 form). Events used here:
  `subscription.active`, `subscription.updated`, `subscription.canceled`,
  `subscription.revoked`, plus `checkout.completed` as a convenience.
  Payload carries `id`, `status`, `current_period_end`, `cancel_at_period_end`,
  `product.id`, `customer.id`, `metadata`.

## Design

### Plan mapping (DB, not env)

`Plan.polarProductId String? @unique` - the admin sets each paid plan's
Polar product id on the admin Plans page. A plan without a Polar product
cannot be checked out (the tenant sees the manual request path as a
fallback). Free stays the `planId = NULL` state; no Polar product.

### Subscription state

New `PolarSubscription` row per tenant (`tenantId` unique,
`polarSubscriptionId` unique): status, current period end, cancel-at-period-
end flag, product id, customer id, last event timestamp. `Tenant.planId`
remains the single entitlement source (PRD 14 unchanged); the subscription
row is bookkeeping + renewal checks.

### Endpoints

- `POST /api/dashboard/billing/checkout` (dashboard, owner-only): body
  `{ planId }`. Server-side: look up the plan, require `polarProductId`,
  create the Polar checkout with `external_customer_id = tenantId`,
  metadata `{ tenantId, planId }`, `success_url` back to the Paket page.
  Returns `{ url }`; the UI redirects.
- `POST /api/dashboard/billing/portal`: creates a Polar customer-session and
  returns the portal URL (update card, see invoices, cancel there too).
- `POST /api/dashboard/billing/cancel`: sets `cancel_at_period_end` on the
  tenant's Polar subscription (plan stays until period end; the revoke
  webhook then downgrades to Free).
- `POST /api/webhooks/polar` (api service, public, raw body): verify the
  Standard Webhooks signature, then:
  - `subscription.active` / `subscription.updated` -> map product id to
    Plan, set `Tenant.planId`, upsert the subscription row, end any open
    plan request as DONE, write a PAID Invoice for the period using the
    PRD 33 daily FX (amount converted from Polar's USD cents to IDR).
  - `subscription.canceled` -> store the cancel-at-period-end flag.
  - `subscription.revoked` -> set `Tenant.planId = NULL` (Free), mark the
    subscription row canceled.
  - Unknown events: 200 and logged, never an error (Polar retries on 5xx).

### Config (env)

- `POLAR_MODE` (`sandbox` | `production`) - selects the base URL.
- `POLAR_ACCESS_TOKEN` - the OAT for that environment.
- `POLAR_WEBHOOK_SECRET` - the webhook endpoint secret (api service).
- Dashboard needs MODE+TOKEN; api needs all three. Secrets are set by the
  owner in Render; `.env.example` documents them.

### UI

- Paket page: "Ajukan Upgrade" for paid plans becomes "Bayar & Aktifkan
  Sekarang" -> checkout redirect when the plan has a Polar product; plans
  without one keep the manual request. New "Kelola Langganan" (portal) and
  "Batalkan Langganan" actions for the active subscription.
- Admin Plans page: Polar Product ID field per plan.
- Admin tenant billing view shows the subscription state (read-only).

### Non-goals

- No proration logic (Polar handles upgrades/downgrades billing).
- No changes to entitlement math, the overdue-downgrade tick, or credit
  metering (PRD 14 unchanged; the tick simply never sees an overdue Polar
  invoice because Polar invoices are PAID on arrival).
- No Polar SDK dependency: a small fetch + zod client in
  `packages/core/src/lib/polar.ts`, consistent with `llm-runtime.ts`.
- Webhook idempotency by event id (a Polar resend of the same event must
  not double-activate); last-write-wins per event timestamp.

## Rollout

Sandbox first: owner creates sandbox products matching the plan prices,
sets the product ids on the admin Plans page, sets the three env vars on
csq-dashboard + csq-api (on the `polar-payments` branch services), then a
test tenant runs a full checkout -> activation -> cancel cycle. Production
switch = flip `POLAR_MODE`, prod token, and re-point the Polar webhook URL.

## Test stack (2026-12-13)

Two fresh Render services were created for this branch so the main
`monorepo` services stay untouched (owner direction):

- `csq-polar-dashboard` / `srv-dcfa6fc0916s73ad9s40` /
  https://csq-polar-dashboard.onrender.com - branch `polar-payments`, env
  cloned from `csq-dashboard` (NEXTAUTH_URL, DASHBOARD_URL and
  GOOGLE_REDIRECT_URI point at the new host), `POLAR_MODE=sandbox`.
- `csq-polar-api` / `srv-dcfa6g7f3r2c7387l7mg` /
  https://csq-polar-api.onrender.com - branch `polar-payments`, env cloned
  from `csq-api`, `POLAR_MODE=sandbox`.

Both use the clone Neon branch (same DATABASE_URL as the monorepo stack).
Still owner-supplied: `POLAR_ACCESS_TOKEN` (both) and
`POLAR_WEBHOOK_SECRET` (api only); until then checkout reports "belum
aktif" and the webhook rejects every call (403, by design). Polar webhook
URL for sandbox: `https://csq-polar-api.onrender.com/api/webhooks/polar`.
