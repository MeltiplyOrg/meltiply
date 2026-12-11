-- meltiply-release-phase: expand
-- Self-service workspace/account deletion (#313): durable deletion jobs that
-- drive the resumable teardown (Polar subscription revoke, provider OAuth
-- revocation, R2 media purge, then the tenant cascade), plus minimal
-- non-PII deletion receipts. Job rows deliberately carry no foreign keys to
-- organizations or users: a job must survive the deletion it performs so
-- its status stays readable afterwards, and a retry must converge rather
-- than collide with rows the cascade already removed. Receipts keep only
-- counts and timestamps -- never an email, name, or user id.

CREATE TABLE workspace_deletion_jobs (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope                     TEXT NOT NULL,
    org_id                    UUID,
    requested_by_user_id      UUID NOT NULL,
    status                    TEXT NOT NULL DEFAULT 'pending',
    attempt_count             INTEGER NOT NULL DEFAULT 0,
    lease_expires_at          TIMESTAMPTZ,
    polar_revoked_at          TIMESTAMPTZ,
    oauth_revoked_at          TIMESTAMPTZ,
    media_purged_at           TIMESTAMPTZ,
    database_deleted_at       TIMESTAMPTZ,
    oauth_accounts_total      INTEGER NOT NULL DEFAULT 0,
    oauth_revoked_count       INTEGER NOT NULL DEFAULT 0,
    oauth_failed_count        INTEGER NOT NULL DEFAULT 0,
    media_objects_total       INTEGER NOT NULL DEFAULT 0,
    media_deleted_count       INTEGER NOT NULL DEFAULT 0,
    last_error_code           TEXT,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT workspace_deletion_jobs_scope_check
        CHECK (scope IN ('workspace', 'account')),
    CONSTRAINT workspace_deletion_jobs_status_check
        CHECK (status IN ('pending', 'running', 'failed', 'completed')),
    CONSTRAINT workspace_deletion_jobs_scope_org_check
        CHECK ((scope = 'account') OR (org_id IS NOT NULL)),
    CONSTRAINT workspace_deletion_jobs_attempt_count_check
        CHECK (attempt_count >= 0),
    CONSTRAINT workspace_deletion_jobs_counts_check
        CHECK (oauth_accounts_total >= 0
               AND oauth_revoked_count >= 0
               AND oauth_failed_count >= 0
               AND media_objects_total >= 0
               AND media_deleted_count >= 0),
    CONSTRAINT workspace_deletion_jobs_last_error_check
        CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z][a-z_]{0,63}$')
);

CREATE UNIQUE INDEX workspace_deletion_jobs_one_active_workspace
    ON workspace_deletion_jobs (org_id)
    WHERE scope = 'workspace' AND status IN ('pending', 'running', 'failed');
CREATE UNIQUE INDEX workspace_deletion_jobs_one_active_account
    ON workspace_deletion_jobs (requested_by_user_id)
    WHERE scope = 'account' AND status IN ('pending', 'running', 'failed');
CREATE INDEX workspace_deletion_jobs_org_created
    ON workspace_deletion_jobs (org_id, created_at DESC);
CREATE INDEX workspace_deletion_jobs_user_created
    ON workspace_deletion_jobs (requested_by_user_id, created_at DESC);

CREATE TABLE deletion_receipts (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope                 TEXT NOT NULL,
    org_id                UUID,
    completed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    oauth_revoked_count   INTEGER NOT NULL DEFAULT 0,
    oauth_failed_count    INTEGER NOT NULL DEFAULT 0,
    media_deleted_count   INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT deletion_receipts_scope_check
        CHECK (scope IN ('workspace', 'account')),
    CONSTRAINT deletion_receipts_counts_check
        CHECK (oauth_revoked_count >= 0
               AND oauth_failed_count >= 0
               AND media_deleted_count >= 0)
);

ALTER TABLE workspace_deletion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_deletion_jobs FORCE ROW LEVEL SECURITY;
GRANT ALL ON workspace_deletion_jobs TO meltiply_system;

ALTER TABLE deletion_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_receipts FORCE ROW LEVEL SECURITY;
GRANT ALL ON deletion_receipts TO meltiply_system;
