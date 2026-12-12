-- meltiply-release-phase: expand

CREATE INDEX IF NOT EXISTS idx_operator_actions_created_id
    ON operator_actions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_operator_actions_target_user_created
    ON operator_actions(target_user_id, created_at DESC, id DESC)
    WHERE target_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_operator_actions_target_workspace_created
    ON operator_actions(target_workspace_id, created_at DESC, id DESC)
    WHERE target_workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_operator_actions_action_created
    ON operator_actions(action, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_users_created_id
    ON users(created_at, id);
CREATE INDEX IF NOT EXISTS idx_organizations_created_id
    ON organizations(created_at, id);

CREATE INDEX IF NOT EXISTS idx_distributions_org_platform_published_at
    ON distributions(org_id, platform, published_at, id)
    WHERE status = 'published';
CREATE INDEX IF NOT EXISTS idx_distributions_org_account_published_at
    ON distributions(org_id, platform_account_id, published_at, id)
    WHERE status = 'published' AND platform_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_lower_email
    ON users(lower(email));
CREATE INDEX IF NOT EXISTS idx_auth_user_lower_email
    ON "user"(lower(email));
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_pending_lower_email
    ON workspace_invitations(lower(email), created_at, id)
    WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_invitations_invited_by
    ON workspace_invitations(invited_by)
    WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_uploaded_by
    ON assets(uploaded_by)
    WHERE uploaded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_upload_sessions_uploaded_by
    ON asset_upload_sessions(uploaded_by)
    WHERE uploaded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_workspace_audit_entries_actor_user
    ON workspace_audit_entries(actor_user_id)
    WHERE actor_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_device_code_user
    ON "deviceCode"("userId")
    WHERE "userId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_flow_steps_org_id
    ON flow_steps(org_id);
CREATE INDEX IF NOT EXISTS idx_flow_steps_parent_step
    ON flow_steps(parent_step_id)
    WHERE parent_step_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_post_attachments_org_id
    ON post_attachments(org_id);
CREATE INDEX IF NOT EXISTS idx_provider_operation_media_org_id
    ON provider_operation_media(org_id);
CREATE INDEX IF NOT EXISTS idx_provider_operation_media_rendition
    ON provider_operation_media(rendition_id)
    WHERE rendition_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_publishing_queues_org_id
    ON publishing_queues(org_id);
CREATE INDEX IF NOT EXISTS idx_publishing_queue_memberships_org_id
    ON publishing_queue_memberships(org_id);
CREATE INDEX IF NOT EXISTS idx_publishing_queue_memberships_post_id_all
    ON publishing_queue_memberships(post_id);
