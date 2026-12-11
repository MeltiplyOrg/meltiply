-- meltiply-release-phase: expand
-- Polar billing sync state on workspace_entitlements (#310): the Polar
-- customer/subscription ids, current period, cancel-at-period-end flag, and
-- the newest applied webhook event instant. The event instant is the
-- out-of-order guard: a subscription webhook whose modified_at is older than
-- the stored instant never overwrites newer entitlement state. Webhook
-- delivery dedupe reuses the existing webhook_events table
-- (provider = 'polar', event_id = webhook-id).
--
-- subscription_status gains 'paused': Polar pauses a subscription at period
-- end (benefits revoked until it resumes), which is neither 'canceled' nor
-- 'past_due'. Manual overrides (override_* columns from 039) are untouched by
-- billing sync; only the base limit columns move with the Polar plan.

ALTER TABLE workspace_entitlements
  ADD COLUMN polar_customer_id TEXT,
  ADD COLUMN polar_subscription_id TEXT,
  ADD COLUMN polar_current_period_start TIMESTAMPTZ,
  ADD COLUMN polar_current_period_end TIMESTAMPTZ,
  ADD COLUMN polar_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN polar_last_event_at TIMESTAMPTZ,
  DROP CONSTRAINT IF EXISTS workspace_entitlements_subscription_status_check;

ALTER TABLE workspace_entitlements
  ADD CONSTRAINT workspace_entitlements_subscription_status_check
    CHECK (subscription_status IN ('none', 'trialing', 'active', 'past_due', 'canceled', 'paused')),
  ADD CONSTRAINT workspace_entitlements_polar_customer_id_check
    CHECK (polar_customer_id IS NULL OR (
      length(btrim(polar_customer_id)) BETWEEN 1 AND 128
      AND polar_customer_id !~ '[[:cntrl:]]'
    )),
  ADD CONSTRAINT workspace_entitlements_polar_subscription_id_check
    CHECK (polar_subscription_id IS NULL OR (
      length(btrim(polar_subscription_id)) BETWEEN 1 AND 128
      AND polar_subscription_id !~ '[[:cntrl:]]'
    ));
