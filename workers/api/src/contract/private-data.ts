import { z } from "zod";

import { WorkspaceEntitlementLimits, WorkspaceEntitlementOverrides } from "./entitlements";
import { defineMutation, defineQuery, noInput } from "./operation";
import { nullableTimestamp, timestamp, WorkspaceRole, workspaceParams } from "./workspace-shared";

const stringList = z.array(z.string());

const ExportedWorkspace = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedWorkspace" });

const ExportedEntitlements = z
  .strictObject({
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    subscription_status: z.enum(["none", "trialing", "active", "past_due", "canceled", "paused"]),
    status: z.enum(["active", "suspended"]),
    publishing_frozen: z.boolean(),
    suspended_at: nullableTimestamp,
    suspension_reason: z.string().nullable(),
    limits: WorkspaceEntitlementLimits,
    overrides: WorkspaceEntitlementOverrides,
    polar_customer_id: z.string().nullable(),
    polar_subscription_id: z.string().nullable(),
    current_period_start: nullableTimestamp,
    current_period_end: nullableTimestamp,
    cancel_at_period_end: z.boolean(),
  })
  .meta({ id: "ExportedEntitlements" });

const ExportedMember = z
  .strictObject({
    user_id: z.string().meta({ format: "uuid" }),
    email: z.string(),
    display_name: z.string().nullable(),
    avatar_url: z.string().nullable(),
    role: WorkspaceRole,
    suspended_at: nullableTimestamp,
    created_at: timestamp,
  })
  .meta({ id: "ExportedMember" });

const ExportedBrandProfile = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    description: z.string().nullable(),
    color: z.string(),
    deleted_at: nullableTimestamp,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedBrandProfile" });

const ExportedPlatformAccount = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    platform: z.string(),
    platform_user_id: z.string(),
    display_name: z.string().nullable(),
    connection_status: z.string(),
    token_expires_at: nullableTimestamp,
    scopes: stringList,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedPlatformAccount" });

const ExportedPost = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    title: z.string(),
    default_text: z.string(),
    status: z.string(),
    deleted_at: nullableTimestamp,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedPost" });

const ExportedDistribution = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    post_id: z.string().meta({ format: "uuid" }),
    platform_account_id: z.string().meta({ format: "uuid" }).nullable(),
    platform: z.string(),
    status: z.string(),
    scheduled_at: nullableTimestamp,
    published_at: nullableTimestamp,
    platform_post_id: z.string().nullable(),
    platform_url: z.string().nullable(),
    title_override: z.string().nullable(),
    description_override: z.string().nullable(),
    hashtags: stringList,
    error_message: z.string().nullable(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedDistribution" });

const ExportedAsset = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    title: z.string(),
    mime_type: z.string().nullable(),
    file_size: z.number().int().nullable(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    duration_sec: z.number().int().nullable(),
    status: z.string(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedAsset" });

const ExportedPublishingQueue = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    timezone: z.string(),
    slots: z.unknown(),
    deleted_at: nullableTimestamp,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "ExportedPublishingQueue" });

const ExportedAuditEntry = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    actor_user_id: z.string().meta({ format: "uuid" }).nullable(),
    action: z.string(),
    target_type: z.string(),
    target_id: z.string(),
    created_at: timestamp,
  })
  .meta({ id: "ExportedAuditEntry" });

const WorkspaceDataExport = z
  .strictObject({
    exported_at: timestamp,
    truncated: z.boolean(),
    workspace: ExportedWorkspace,
    entitlements: ExportedEntitlements.nullable(),
    members: z.array(ExportedMember),
    brand_profiles: z.array(ExportedBrandProfile),
    platform_accounts: z.array(ExportedPlatformAccount),
    posts: z.array(ExportedPost),
    distributions: z.array(ExportedDistribution),
    assets: z.array(ExportedAsset),
    publishing_queues: z.array(ExportedPublishingQueue),
    audit_entries: z.array(ExportedAuditEntry),
  })
  .meta({ id: "WorkspaceDataExport" });

export const exportWorkspaceData = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/export",
  operationId: "exportWorkspaceData",
  summary: "Download a structured export of the workspace",
  description:
    "Returns one JSON document with the workspace configuration, members,\n" +
    "plan and limits, Brand Profiles, connected Platform accounts (metadata\n" +
    "only), Posts, Distributions, Assets, publishing queues, and audit\n" +
    "history. Raw OAuth access and refresh tokens and other provider\n" +
    "credential material are never included. Requires the Workspace admin\n" +
    "role. Each collection is capped; truncated is true when a cap was hit.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace data export document.", schema: WorkspaceDataExport },
  errors: [401, 403, 404],
  noStore: true,
});

const DeletionSteps = z
  .strictObject({
    polar_revoked: z.boolean(),
    oauth_revoked: z.boolean(),
    media_purged: z.boolean(),
    database_deleted: z.boolean(),
  })
  .meta({ id: "DeletionSteps" });

const WorkspaceDeletionJob = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    scope: z.enum(["workspace", "account"]),
    workspace_id: z.string().meta({ format: "uuid" }).nullable(),
    status: z.enum(["pending", "running", "failed", "completed"]),
    attempt_count: z.number().int().min(0),
    steps: DeletionSteps,
    oauth_accounts_total: z.number().int().min(0),
    oauth_revoked_count: z.number().int().min(0),
    oauth_failed_count: z.number().int().min(0),
    media_objects_total: z.number().int().min(0),
    media_deleted_count: z.number().int().min(0),
    last_error_code: z.string().nullable(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "WorkspaceDeletionJob" });

const WorkspaceDeletionRequest = z
  .strictObject({
    confirmation: z.string().min(1),
  })
  .meta({ id: "WorkspaceDeletionRequest" });

const AccountDeletionRequest = z
  .strictObject({
    confirmation: z.literal("DELETE"),
  })
  .meta({ id: "AccountDeletionRequest" });

const deletionErrors = [400, 401, 403, 404, 409] as const;

export const deleteWorkspace = defineMutation({
  method: "post",
  path: "/workspaces/{workspaceId}/deletion",
  operationId: "deleteWorkspace",
  summary: "Permanently delete a workspace",
  description:
    "Starts permanent deletion of the addressed workspace. confirmation\n" +
    "must equal the workspace slug. Teardown runs in order and is safe to\n" +
    "retry: the active Polar subscription is revoked in cloud mode,\n" +
    "connected Platform OAuth tokens are revoked upstream, stored media\n" +
    "objects are purged, and then the tenant rows are deleted. One active\n" +
    "deletion job exists per workspace; retrying this operation while a job\n" +
    "is failed resumes it. Requires the Workspace admin role. When the\n" +
    "deleted workspace was the caller's personal workspace and no other\n" +
    "membership remains, the caller's account is deleted as well. Poll\n" +
    "getWorkspaceDeletion for progress.\n",
  params: workspaceParams,
  body: WorkspaceDeletionRequest,
  status: 202,
  success: { description: "Deletion job accepted or already in progress.", schema: WorkspaceDeletionJob },
  errors: deletionErrors,
  keyless: true,
});

export const getWorkspaceDeletion = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/deletion",
  operationId: "getWorkspaceDeletion",
  summary: "Read workspace deletion progress",
  description:
    "Returns the latest deletion job for the workspace, including per-step\n" +
    "progress and counters. After the workspace rows are gone only the user\n" +
    "who requested the deletion can read it.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace deletion job.", schema: WorkspaceDeletionJob },
  errors: [401, 403, 404],
  noStore: true,
});

const emptyParams = z.object({});

export const deleteCurrentAccount = defineMutation({
  method: "post",
  path: "/users/me/deletion",
  operationId: "deleteCurrentAccount",
  summary: "Permanently delete the current account",
  description:
    "Starts permanent deletion of the caller's own account. confirmation\n" +
    "must be the literal DELETE. Every workspace that only the caller belongs\n" +
    "to is torn down like a workspace deletion and removed; memberships in\n" +
    "other workspaces are simply removed. The request is refused with 409\n" +
    "while the caller's personal workspace has other members, or while the\n" +
    "caller is the only admin of a workspace that has other members.\n" +
    "Sessions are revoked and the user record is\n" +
    "deleted last, so signing in again with the old credentials fails. One\n" +
    "active deletion job exists per account; retrying resumes a failed job.\n" +
    "The installation owner cannot delete the account before transferring\n" +
    "ownership.\n",
  params: emptyParams,
  body: AccountDeletionRequest,
  status: 202,
  success: { description: "Deletion job accepted or already in progress.", schema: WorkspaceDeletionJob },
  errors: deletionErrors,
  keyless: true,
});

export const getCurrentAccountDeletion = defineQuery({
  method: "get",
  path: "/users/me/deletion",
  operationId: "getCurrentAccountDeletion",
  summary: "Read current account deletion progress",
  description:
    "Returns the latest account deletion job for the signed-in user.\n" +
    "Once deletion completes the account no longer exists and this\n" +
    "operation cannot be called again.\n",
  params: emptyParams,
  query: noInput,
  status: 200,
  success: { description: "Account deletion job.", schema: WorkspaceDeletionJob },
  errors: [401, 404],
  noStore: true,
});
