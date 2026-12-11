import type { EffectTransactionClient } from "@meltiply/database";
import { isoDateTime, isoDateTimeOrNull, type DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import { CoreApiError } from "./api-errors";
import { normalizeWorkspaceRole } from "./authorization";

const exportRowLimit = 5000;

interface WorkspaceExportOrgRow extends Record<string, unknown> {
  created_at: Date | string;
  id: string;
  name: string;
  slug: string;
  updated_at: Date | string;
}

interface EntitlementExportRow extends Record<string, unknown> {
  max_connected_accounts: number;
  max_daily_publishes: number;
  max_storage_bytes: number | string;
  override_connected_accounts: number | null;
  override_daily_publishes: number | null;
  override_storage_bytes: number | string | null;
  plan_tier: string;
  polar_cancel_at_period_end: boolean;
  polar_current_period_end: Date | string | null;
  polar_current_period_start: Date | string | null;
  polar_customer_id: string | null;
  polar_subscription_id: string | null;
  publishing_frozen: boolean;
  status: string;
  subscription_status: string;
  suspended_at: Date | string | null;
  suspension_reason: string | null;
}

interface MemberExportRow extends Record<string, unknown> {
  avatar_url: string | null;
  created_at: Date | string;
  display_name: string | null;
  email: string;
  role: string;
  suspended_at: Date | string | null;
  user_id: string;
}

interface BrandProfileExportRow extends Record<string, unknown> {
  color: string;
  created_at: Date | string;
  deleted_at: Date | string | null;
  description: string | null;
  id: string;
  name: string;
  updated_at: Date | string;
}

interface PlatformAccountExportRow extends Record<string, unknown> {
  brand_profile_id: string;
  connection_status: string;
  created_at: Date | string;
  display_name: string | null;
  id: string;
  platform: string;
  platform_user_id: string;
  scopes: string[];
  token_expires_at: Date | string | null;
  updated_at: Date | string;
}

interface PostExportRow extends Record<string, unknown> {
  brand_profile_id: string;
  created_at: Date | string;
  default_text: string;
  deleted_at: Date | string | null;
  id: string;
  status: string;
  title: string;
  updated_at: Date | string;
}

interface DistributionExportRow extends Record<string, unknown> {
  brand_profile_id: string;
  created_at: Date | string;
  description_override: string | null;
  error_message: string | null;
  hashtags: string[];
  id: string;
  platform: string;
  platform_account_id: string | null;
  platform_post_id: string | null;
  platform_url: string | null;
  post_id: string;
  published_at: Date | string | null;
  scheduled_at: Date | string | null;
  status: string;
  title_override: string | null;
  updated_at: Date | string;
}

interface AssetExportRow extends Record<string, unknown> {
  brand_profile_id: string;
  created_at: Date | string;
  duration_sec: number | string | null;
  file_size: number | string | null;
  height: number | string | null;
  id: string;
  mime_type: string | null;
  status: string;
  title: string;
  updated_at: Date | string;
  width: number | string | null;
}

interface QueueExportRow extends Record<string, unknown> {
  brand_profile_id: string;
  created_at: Date | string;
  deleted_at: Date | string | null;
  id: string;
  name: string;
  slots: unknown;
  timezone: string;
  updated_at: Date | string;
}

interface AuditExportRow extends Record<string, unknown> {
  action: string;
  actor_user_id: string | null;
  created_at: Date | string;
  id: string;
  target_id: string;
  target_type: string;
}

interface ExportSection<Row> {
  readonly rows: Row[];
  readonly truncated: boolean;
}

interface ExportRows {
  readonly assets: ExportSection<AssetExportRow>;
  readonly audit: ExportSection<AuditExportRow>;
  readonly brandProfiles: ExportSection<BrandProfileExportRow>;
  readonly distributions: ExportSection<DistributionExportRow>;
  readonly entitlements: EntitlementExportRow | null;
  readonly members: ExportSection<MemberExportRow>;
  readonly platformAccounts: ExportSection<PlatformAccountExportRow>;
  readonly posts: ExportSection<PostExportRow>;
  readonly queues: ExportSection<QueueExportRow>;
}

function numberOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function capped<Row>(rows: Row[]): ExportSection<Row> {
  return rows.length > exportRowLimit
    ? { rows: rows.slice(0, exportRowLimit), truncated: true }
    : { rows, truncated: false };
}

function loadSection<Row extends Record<string, unknown>>(
  client: EffectTransactionClient,
  sql: string,
  workspaceId: string,
): Effect.Effect<ExportSection<Row>, DatabaseError> {
  return client
    .query<Row>(sql, [workspaceId, exportRowLimit + 1])
    .pipe(Effect.map((result) => capped(result.rows)));
}

function loadExportRows(
  client: EffectTransactionClient,
  workspaceId: string,
): Effect.Effect<ExportRows, DatabaseError> {
  return Effect.gen(function* () {
    const entitlementsResult = yield* client.query<EntitlementExportRow>(
      `SELECT plan_tier, subscription_status, status, publishing_frozen, suspended_at,
              suspension_reason, max_connected_accounts, max_daily_publishes, max_storage_bytes,
              override_connected_accounts, override_daily_publishes, override_storage_bytes,
              polar_customer_id, polar_subscription_id, polar_current_period_start,
              polar_current_period_end, polar_cancel_at_period_end
       FROM workspace_entitlements WHERE org_id = $1`,
      [workspaceId],
    );
    const members = yield* loadSection<MemberExportRow>(
      client,
      `SELECT om.user_id, u.email, u.display_name, u.avatar_url, om.role, u.suspended_at, om.created_at
       FROM org_members om JOIN users u ON u.id = om.user_id
       WHERE om.org_id = $1 ORDER BY om.created_at ASC, om.user_id ASC LIMIT $2`,
      workspaceId,
    );
    const brandProfiles = yield* loadSection<BrandProfileExportRow>(
      client,
      `SELECT id, name, description, color, deleted_at, created_at, updated_at
       FROM brand_profiles WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const platformAccounts = yield* loadSection<PlatformAccountExportRow>(
      client,
      `SELECT id, brand_profile_id, platform, platform_user_id, display_name, connection_status,
              token_expires_at, COALESCE(scopes, ARRAY[]::TEXT[]) AS scopes, created_at, updated_at
       FROM platform_accounts WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const posts = yield* loadSection<PostExportRow>(
      client,
      `SELECT id, brand_profile_id, title, default_text, status, deleted_at, created_at, updated_at
       FROM posts WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const distributions = yield* loadSection<DistributionExportRow>(
      client,
      `SELECT id, brand_profile_id, post_id, platform_account_id, platform, status, scheduled_at,
              published_at, platform_post_id, platform_url, title_override, description_override,
              COALESCE(hashtags, ARRAY[]::TEXT[]) AS hashtags, error_message, created_at, updated_at
       FROM distributions WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const assets = yield* loadSection<AssetExportRow>(
      client,
      `SELECT id, brand_profile_id, title, mime_type, file_size, width, height,
              duration_sec, status, created_at, updated_at
       FROM assets WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const queues = yield* loadSection<QueueExportRow>(
      client,
      `SELECT id, brand_profile_id, name, timezone, slots, deleted_at, created_at, updated_at
       FROM publishing_queues WHERE org_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
      workspaceId,
    );
    const audit = yield* loadSection<AuditExportRow>(
      client,
      `SELECT id, actor_user_id, action, target_type, target_id, created_at
       FROM workspace_audit_entries WHERE org_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      workspaceId,
    );
    return {
      assets,
      audit,
      brandProfiles,
      distributions,
      entitlements: entitlementsResult.rows[0] ?? null,
      members,
      platformAccounts,
      posts,
      queues,
    };
  });
}

function exportedEntitlements(row: EntitlementExportRow | null) {
  if (row === null) return null;
  return {
    cancel_at_period_end: row.polar_cancel_at_period_end,
    current_period_end: isoDateTimeOrNull(row.polar_current_period_end),
    current_period_start: isoDateTimeOrNull(row.polar_current_period_start),
    limits: {
      connected_accounts: row.max_connected_accounts,
      daily_publishes: row.max_daily_publishes,
      storage_bytes: Number(row.max_storage_bytes),
    },
    overrides: {
      connected_accounts: row.override_connected_accounts,
      daily_publishes: row.override_daily_publishes,
      storage_bytes: row.override_storage_bytes === null ? null : Number(row.override_storage_bytes),
    },
    plan_tier: row.plan_tier,
    polar_customer_id: row.polar_customer_id,
    polar_subscription_id: row.polar_subscription_id,
    publishing_frozen: row.publishing_frozen,
    status: row.status,
    subscription_status: row.subscription_status,
    suspended_at: isoDateTimeOrNull(row.suspended_at),
    suspension_reason: row.suspension_reason,
  };
}

function mapAssetCollections(rows: ExportRows) {
  return {
    assets: rows.assets.rows.map((row) => ({
      brand_profile_id: row.brand_profile_id,
      created_at: isoDateTime(row.created_at),
      duration_sec: numberOrNull(row.duration_sec),
      file_size: numberOrNull(row.file_size),
      height: numberOrNull(row.height),
      id: row.id,
      mime_type: row.mime_type,
      status: row.status,
      title: row.title,
      updated_at: isoDateTime(row.updated_at),
      width: numberOrNull(row.width),
    })),
    audit_entries: rows.audit.rows.map((row) => ({
      action: row.action,
      actor_user_id: row.actor_user_id,
      created_at: isoDateTime(row.created_at),
      id: row.id,
      target_id: row.target_id,
      target_type: row.target_type,
    })),
    brand_profiles: rows.brandProfiles.rows.map((row) => ({
      color: row.color,
      created_at: isoDateTime(row.created_at),
      deleted_at: isoDateTimeOrNull(row.deleted_at),
      description: row.description,
      id: row.id,
      name: row.name,
      updated_at: isoDateTime(row.updated_at),
    })),
    distributions: rows.distributions.rows.map((row) => ({
      brand_profile_id: row.brand_profile_id,
      created_at: isoDateTime(row.created_at),
      description_override: row.description_override,
      error_message: row.error_message,
      hashtags: row.hashtags,
      id: row.id,
      platform: row.platform,
      platform_account_id: row.platform_account_id,
      platform_post_id: row.platform_post_id,
      platform_url: row.platform_url,
      post_id: row.post_id,
      published_at: isoDateTimeOrNull(row.published_at),
      scheduled_at: isoDateTimeOrNull(row.scheduled_at),
      status: row.status,
      title_override: row.title_override,
      updated_at: isoDateTime(row.updated_at),
    })),
  };
}

function mapMembershipCollections(rows: ExportRows) {
  return {
    members: rows.members.rows.map((row) => ({
      avatar_url: row.avatar_url,
      created_at: isoDateTime(row.created_at),
      display_name: row.display_name,
      email: row.email,
      role: normalizeWorkspaceRole(row.role),
      suspended_at: isoDateTimeOrNull(row.suspended_at),
      user_id: row.user_id,
    })),
    platform_accounts: rows.platformAccounts.rows.map((row) => ({
      brand_profile_id: row.brand_profile_id,
      connection_status: row.connection_status,
      created_at: isoDateTime(row.created_at),
      display_name: row.display_name,
      id: row.id,
      platform: row.platform,
      platform_user_id: row.platform_user_id,
      scopes: row.scopes,
      token_expires_at: isoDateTimeOrNull(row.token_expires_at),
      updated_at: isoDateTime(row.updated_at),
    })),
    posts: rows.posts.rows.map((row) => ({
      brand_profile_id: row.brand_profile_id,
      created_at: isoDateTime(row.created_at),
      default_text: row.default_text,
      deleted_at: isoDateTimeOrNull(row.deleted_at),
      id: row.id,
      status: row.status,
      title: row.title,
      updated_at: isoDateTime(row.updated_at),
    })),
    publishing_queues: rows.queues.rows.map((row) => ({
      brand_profile_id: row.brand_profile_id,
      created_at: isoDateTime(row.created_at),
      deleted_at: isoDateTimeOrNull(row.deleted_at),
      id: row.id,
      name: row.name,
      slots: row.slots,
      timezone: row.timezone,
      updated_at: isoDateTime(row.updated_at),
    })),
  };
}

export function buildWorkspaceExport(
  client: EffectTransactionClient,
  workspaceId: string,
) {
  return Effect.gen(function* () {
    const workspaceResult = yield* client.query<WorkspaceExportOrgRow>(
      "SELECT id, name, slug, created_at, updated_at FROM organizations WHERE id = $1",
      [workspaceId],
    );
    const workspace = workspaceResult.rows[0];
    if (!workspace) {
      return yield* Effect.fail(
        new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
      );
    }
    const rows = yield* loadExportRows(client, workspaceId);
    const sections = [
      rows.assets,
      rows.audit,
      rows.brandProfiles,
      rows.distributions,
      rows.members,
      rows.platformAccounts,
      rows.posts,
      rows.queues,
    ];
    return {
      ...mapAssetCollections(rows),
      ...mapMembershipCollections(rows),
      entitlements: exportedEntitlements(rows.entitlements),
      exported_at: isoDateTime(new Date()),
      truncated: sections.some((section) => section.truncated),
      workspace: {
        created_at: isoDateTime(workspace.created_at),
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        updated_at: isoDateTime(workspace.updated_at),
      },
    };
  });
}
