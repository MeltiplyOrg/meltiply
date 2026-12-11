-- meltiply-release-phase: expand
-- Platform operator management (#309): Better Auth global admin fields on
-- the auth user, and the operator audit log extended from distribution
-- reconciliation to user/workspace administration. Audit rows are
-- append-only (trigger) and hash-chained (prev_hash/entry_hash, computed by
-- the API worker under an advisory lock) so edits or deletions are evident.

ALTER TABLE "user" ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banReason" TEXT;
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banExpires" TIMESTAMPTZ;

ALTER TABLE "user" DROP CONSTRAINT IF EXISTS user_role_check;
ALTER TABLE "user" ADD CONSTRAINT user_role_check CHECK (role IN ('user', 'admin'));

ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "impersonatedBy" TEXT;

ALTER TABLE operator_actions ADD COLUMN IF NOT EXISTS target_user_id UUID;
ALTER TABLE operator_actions ADD COLUMN IF NOT EXISTS target_workspace_id UUID;
ALTER TABLE operator_actions ADD COLUMN IF NOT EXISTS prev_hash TEXT;
ALTER TABLE operator_actions ADD COLUMN IF NOT EXISTS entry_hash TEXT;

ALTER TABLE operator_actions DROP CONSTRAINT IF EXISTS operator_actions_action_check;
ALTER TABLE operator_actions ADD CONSTRAINT operator_actions_action_check CHECK (
    action IN (
        'resolve_distribution_reconciliation',
        'resolve_billing_reconciliation',
        'ban_user',
        'unban_user',
        'suspend_workspace',
        'unsuspend_workspace',
        'set_publishing_frozen',
        'set_workspace_overrides',
        'search_users',
        'search_workspaces',
        'inspect_user',
        'inspect_workspace',
        'list_audit'
    )
);

ALTER TABLE operator_actions DROP CONSTRAINT IF EXISTS operator_actions_target_type_check;
ALTER TABLE operator_actions ADD CONSTRAINT operator_actions_target_type_check CHECK (
    target_type IN ('distribution', 'billing_operation', 'user', 'workspace', 'search')
);

CREATE OR REPLACE FUNCTION public.operator_actions_append_only() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'operator_actions are append-only';
END;
$$;

DROP TRIGGER IF EXISTS operator_actions_append_only ON operator_actions;
CREATE TRIGGER operator_actions_append_only
    BEFORE UPDATE OR DELETE ON operator_actions
    FOR EACH ROW EXECUTE FUNCTION public.operator_actions_append_only();

ALTER TABLE operator_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE operator_actions FORCE ROW LEVEL SECURITY;

CREATE POLICY operator_actions_system_all ON operator_actions FOR ALL TO meltiply_system
    USING (true) WITH CHECK (true);
GRANT ALL ON operator_actions TO meltiply_system;
REVOKE ALL ON operator_actions FROM PUBLIC;
REVOKE ALL ON operator_actions FROM meltiply_rls;
