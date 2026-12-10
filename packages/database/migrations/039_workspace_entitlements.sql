-- meltiply-release-phase: expand
-- Per-workspace cloud entitlements: plan tier, subscription status, numeric
-- limits with optional manual overrides, and moderation state. One row per
-- workspace, backfilled for every existing organization. New cloud workspaces
-- get a row at provisioning; selfhost workspaces get one too, but the API and
-- automation evaluators ignore it (selfhost is always unlimited).
--
-- Column defaults are the tight free/trial cloud limits, so a bare insert at
-- provisioning time already lands on them:
--   connected accounts 2, daily publishes 10, R2 storage 256 MiB.
-- An override column, when set, wins over the base limit column. Billing sync
-- (#310) and operator actions (#309/#311) update base limits, overrides, and
-- status through the system role only.
--
-- Tenant rows are read-only: meltiply_rls may SELECT its own workspace row
-- (the read endpoint and tenant-side quota checks) and nothing else. Writes
-- go through meltiply_system (BYPASSRLS), which also reads across tenants for
-- the automation publish gate.

CREATE TABLE workspace_entitlements (
    org_id                      UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    plan_tier                   TEXT NOT NULL DEFAULT 'free',
    subscription_status         TEXT NOT NULL DEFAULT 'none',
    status                      TEXT NOT NULL DEFAULT 'active',
    publishing_frozen           BOOLEAN NOT NULL DEFAULT FALSE,
    suspended_at                TIMESTAMPTZ,
    suspension_reason           TEXT,
    max_connected_accounts      INTEGER NOT NULL DEFAULT 2,
    max_daily_publishes         INTEGER NOT NULL DEFAULT 10,
    max_storage_bytes           BIGINT NOT NULL DEFAULT 268435456,
    override_connected_accounts INTEGER,
    override_daily_publishes    INTEGER,
    override_storage_bytes      BIGINT,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT workspace_entitlements_plan_tier_check
        CHECK (plan_tier IN ('free', 'trial', 'pro', 'team', 'enterprise')),
    CONSTRAINT workspace_entitlements_subscription_status_check
        CHECK (subscription_status IN ('none', 'trialing', 'active', 'past_due', 'canceled')),
    CONSTRAINT workspace_entitlements_status_check
        CHECK (status IN ('active', 'suspended')),
    CONSTRAINT workspace_entitlements_suspension_pairing_check
        CHECK ((status = 'suspended') = (suspended_at IS NOT NULL)),
    CONSTRAINT workspace_entitlements_suspension_reason_check
        CHECK (suspension_reason IS NULL OR (
            length(btrim(suspension_reason)) BETWEEN 1 AND 500
            AND suspension_reason !~ '[[:cntrl:]]'
        )),
    CONSTRAINT workspace_entitlements_connected_accounts_check
        CHECK (max_connected_accounts >= 0
               AND (override_connected_accounts IS NULL OR override_connected_accounts >= 0)),
    CONSTRAINT workspace_entitlements_daily_publishes_check
        CHECK (max_daily_publishes >= 0
               AND (override_daily_publishes IS NULL OR override_daily_publishes >= 0)),
    CONSTRAINT workspace_entitlements_storage_bytes_check
        CHECK (max_storage_bytes >= 0
               AND (override_storage_bytes IS NULL OR override_storage_bytes >= 0))
);

INSERT INTO workspace_entitlements (org_id)
SELECT id FROM organizations
ON CONFLICT (org_id) DO NOTHING;

ALTER TABLE workspace_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_entitlements FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_entitlements_read ON workspace_entitlements FOR SELECT TO meltiply_rls
    USING (org_id = (SELECT public.auth_active_org_id()));
GRANT SELECT ON workspace_entitlements TO meltiply_rls;
GRANT ALL ON workspace_entitlements TO meltiply_system;
