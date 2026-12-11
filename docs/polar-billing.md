# Polar hosted billing (cloud only)

Meltiply Cloud sells workspace plans through [Polar](https://polar.sh/docs/integrate/webhooks/delivery),
the Merchant of Record. The API creates Polar Checkout sessions and customer
portal sessions server-side, and a signature-verified webhook keeps
`workspace_entitlements` in sync with the subscription. Prices live only in
Polar; the code maps each product to plan limits in one place
(`WORKSPACE_PLAN_LIMITS` in `packages/domain`): free/trial keep the
migration 039 defaults, pro is 10 connected accounts / 100 publishes per day /
5 GiB, team is 30 / 500 / 25 GiB (placeholders until Polar products are priced).

In `selfhost` mode nothing here is wired: no Polar environment variables are
required, the billing routes answer `404 billing_disabled`, and the webhook
endpoint answers `404` as well.

## Environment variables

Set these on the API worker in cloud mode. All are optional at boot; billing
operations fail cleanly (`503 billing_not_configured`) until the ones they
need are present.

| Variable | Required for | Notes |
| --- | --- | --- |
| `POLAR_ACCESS_TOKEN` | checkout, portal | Organization Access Token (OAT) with checkout-write and customer-sessions-write scopes, created in Polar organization settings. Server-side only; never expose it to clients. |
| `POLAR_WEBHOOK_SECRET` | webhook | Signing secret of the webhook endpoint (`whsec_...`). Server-side only. |
| `POLAR_PRODUCT_PRO_ID` | pro checkout, plan mapping | Polar product id of the pro subscription product in the active environment. |
| `POLAR_PRODUCT_TEAM_ID` | team checkout, plan mapping | Polar product id of the team subscription product in the active environment. |
| `POLAR_API_BASE_URL` | optional | Defaults to `https://api.polar.sh`. Use `https://sandbox-api.polar.sh` against the sandbox. Sandbox and production product ids differ; set the ids that belong to the chosen base URL. |
| `APP_URL` | checkout/portal redirects | Already required by the installation. Checkout returns to `<APP_URL>/settings/billing?checkout_id={CHECKOUT_ID}` and the portal return URL is `<APP_URL>/settings/billing`. |

## One-time Polar setup

1. Switch Polar to the sandbox first (`https://sandbox-api.polar.sh`) and
   create two subscription products, Pro and Team, with your prices. Optionally
   set product metadata `meltiply_plan_tier` to `pro` or `team` on each; the
   webhook mapping accepts it as a fallback when product ids are not
   configured.
2. Create the webhook endpoint (Settings → Webhooks) with URL
   `https://<your-cloud-host>/api/v1/webhooks/polar` and subscribe to all
   `subscription.*` events plus `customer.deleted`. Copy its signing secret
   into `POLAR_WEBHOOK_SECRET`.
3. Create an Organization Access Token with checkout-write and
   customer-sessions-write scopes and store it as `POLAR_ACCESS_TOKEN`.
4. Set `POLAR_PRODUCT_PRO_ID` and `POLAR_PRODUCT_TEAM_ID` to the product ids
   from step 1 (sandbox ids while `POLAR_API_BASE_URL` points at the sandbox).
5. Deploy, then run a test purchase in the sandbox. The workspace plan should
   move to pro/team within seconds of the `subscription.active` webhook; the
   entitlements endpoint shows the synced tier, billing ids, and period.

For local development against the sandbox, Polar rejects `localhost`
endpoints, so forward events with the Polar CLI instead:
`polar webhook listen http://localhost:3000/api/v1/webhooks/polar` and use the
secret it prints.

## How sync behaves

- Every delivery is verified (Standard Webhooks HMAC-SHA256, both current and
  legacy secret schemes, timestamps within five minutes) before anything is
  trusted. Invalid signatures get `403`.
- Deliveries are deduplicated on the Polar `webhook-id` in the existing
  `webhook_events` table (`provider = 'polar'`); a redelivery is a no-op `202`.
- Events carry the full subscription snapshot. The entitlements row stores the
  newest applied event instant (`polar_last_event_at`); an older snapshot
  arriving late never overwrites newer state.
- The workspace is resolved from subscription metadata `workspace_id` (set by
  our checkout), falling back to the Polar customer's `external_id`, which our
  checkout also sets to the workspace id.
- Manual operator overrides (`override_*` columns) are never touched by sync;
  overrides keep winning over the plan base limits.
- Status mapping: `active`/`trialing`/`past_due` keep the purchased plan and
  its limits (`trialing` pro/team trials get that plan's limits). A
  subscription canceled at period end stays on its plan until Polar revokes
  it; `canceled` (revoked) drops the workspace to free limits. `paused` also
  drops to free limits while paused; `unpaid` maps to `past_due` on free
  limits; `incomplete*` maps to `none` on free limits.
- Access is granted from the webhook only, never from the checkout success
  redirect.

## API surface

- `GET /api/v1/workspaces/{workspaceId}/entitlements` now also returns a
  `billing` object: `configured`, `polar_customer_id`,
  `polar_subscription_id`, `current_period_start`, `current_period_end`, and
  `cancel_at_period_end`.
- `POST /api/v1/workspaces/{workspaceId}/billing/checkout` with
  `{ "plan_tier": "pro" | "team" }` (Workspace Admin, idempotency-key required)
  returns `{ checkout_url, expires_at }`. Redirect the browser to
  `checkout_url`.
- `POST /api/v1/workspaces/{workspaceId}/billing/portal` (Workspace Admin,
  idempotency-key required) returns `{ customer_portal_url, expires_at }`.
  Returns `409 billing_customer_not_found` until the workspace has a Polar
  customer (created by its first checkout).
- `POST /api/v1/webhooks/polar` is the Polar webhook endpoint; it is not part
  of the public OpenAPI contract because Polar authenticates it by signature,
  not by workspace session.
