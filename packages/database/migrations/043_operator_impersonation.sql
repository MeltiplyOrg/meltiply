-- meltiply-release-phase: expand
-- Audited operator impersonation (#312): impersonation sessions are ordinary
-- Better Auth sessions carrying impersonatedBy (added by 041); this migration
-- widens the operator audit action set for start/stop entries and records
-- impersonation attribution on workspace audit rows written while viewing
-- as a user.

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
        'list_audit',
        'impersonate_user',
        'end_impersonation'
    )
);

ALTER TABLE workspace_audit_entries ADD COLUMN IF NOT EXISTS impersonated_by TEXT;
