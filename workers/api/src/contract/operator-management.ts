import { codePointLength, isUuid } from "@meltiply/domain";
import { z } from "zod";

import { WorkspaceEntitlementLimits, WorkspaceEntitlementOverrides } from "./entitlements";
import { integerQuery, offsetQuery, textQuery } from "./fields";
import { listOperatorAuditEntries } from "./operator-audit";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { nullableTimestamp, timestamp, WorkspaceRole, workspaceParams } from "./workspace-shared";

const operatorUserId = z
  .string()
  .refine(isUuid, "user_id must be a valid UUID.")
  .meta({ format: "uuid" });

const operatorUserParams = z.object({ userId: operatorUserId });

const operatorSearchQuery = z.object({
  limit: integerQuery("limit", { maximum: 100, minimum: 1 }, z.int().min(1).max(100).default(50)),
  offset: offsetQuery,
  q: textQuery(
    "q",
    320,
    "Case-insensitive substring matched against email and display name, or an exact user/workspace ID or connected social handle.",
  ),
});

const OperatorUserWorkspace = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    role: z.lazy(() => WorkspaceRole),
  })
  .meta({ id: "OperatorUserWorkspace" });

const OperatorUserSummary = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    auth_user_id: z.string(),
    email: z.string().meta({ format: "email" }),
    display_name: z.string().nullable(),
    status: z.enum(["active", "banned", "suspended"]),
    is_installation_owner: z.boolean(),
    created_at: timestamp,
    workspaces: z.array(OperatorUserWorkspace),
  })
  .meta({ id: "OperatorUserSummary" });

export const OperatorUserSearchResponse = z
  .strictObject({
    users: z.array(OperatorUserSummary),
    has_more: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: "OperatorUserSearchResponse" });

const OperatorConnectedChannel = z
  .strictObject({
    platform: z.string(),
    handle: z.string().nullable(),
    platform_user_id: z.string(),
    connection_status: z.string(),
  })
  .meta({ id: "OperatorConnectedChannel" });

const OperatorFailedDistribution = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    platform: z.string(),
    failure_code: z.string().nullable(),
    created_at: timestamp,
  })
  .meta({ id: "OperatorFailedDistribution" });

const OperatorWorkspaceUsage = z
  .strictObject({
    connected_accounts: z.int(),
    daily_publishes_today: z.int(),
    storage_bytes: z.int(),
  })
  .meta({ id: "OperatorWorkspaceUsage" });

const OperatorEntitlementState = z
  .strictObject({
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    subscription_status: z.enum(["none", "trialing", "active", "past_due", "canceled", "paused"]),
    status: z.enum(["active", "suspended"]),
    publishing_frozen: z.boolean(),
    suspended_at: nullableTimestamp,
    suspension_reason: z.string().nullable(),
    limits: WorkspaceEntitlementLimits,
    overrides: WorkspaceEntitlementOverrides,
  })
  .meta({ id: "OperatorEntitlementState" });

const OperatorUserDetailWorkspace = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    role: z.lazy(() => WorkspaceRole),
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    status: z.enum(["active", "suspended"]),
    publishing_frozen: z.boolean(),
    usage: OperatorWorkspaceUsage,
    connected_channels: z.array(OperatorConnectedChannel),
    recent_failed_distributions: z.array(OperatorFailedDistribution),
  })
  .meta({ id: "OperatorUserDetailWorkspace" });

export const OperatorUserDetail = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    auth_user_id: z.string(),
    email: z.string().meta({ format: "email" }),
    display_name: z.string().nullable(),
    status: z.enum(["active", "banned", "suspended"]),
    banned_reason: z.string().nullable(),
    ban_expires: nullableTimestamp,
    suspension_reason: z.string().nullable(),
    is_installation_owner: z.boolean(),
    created_at: timestamp,
    workspaces: z.array(OperatorUserDetailWorkspace),
  })
  .meta({ id: "OperatorUserDetail" });

const OperatorWorkspaceSummary = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    created_at: timestamp,
    member_count: z.int(),
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    status: z.enum(["active", "suspended"]),
  })
  .meta({ id: "OperatorWorkspaceSummary" });

export const OperatorWorkspaceSearchResponse = z
  .strictObject({
    workspaces: z.array(OperatorWorkspaceSummary),
    has_more: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: "OperatorWorkspaceSearchResponse" });

const OperatorWorkspaceMember = z
  .strictObject({
    user_id: z.string().meta({ format: "uuid" }),
    email: z.string().meta({ format: "email" }),
    display_name: z.string().nullable(),
    role: z.lazy(() => WorkspaceRole),
    status: z.enum(["active", "suspended"]),
    is_installation_owner: z.boolean(),
  })
  .meta({ id: "OperatorWorkspaceMember" });

export const OperatorWorkspaceDetail = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    created_at: timestamp,
    updated_at: timestamp,
    entitlements: OperatorEntitlementState,
    usage: OperatorWorkspaceUsage,
    members: z.array(OperatorWorkspaceMember),
    connected_channels: z.array(OperatorConnectedChannel),
    recent_failed_distributions: z.array(OperatorFailedDistribution),
  })
  .meta({ id: "OperatorWorkspaceDetail" });

const reasonRule = "reason must be at most 500 characters and is required.";

const operatorReason = z
  .string({ error: "reason must be a string." })
  .trim()
  .refine(
    (value) =>
      value.length >= 1 && codePointLength(value) <= 500 && !/[\u0000-\u001f\u007f]/.test(value),
    reasonRule,
  );

const nonNegativeInt = z.int().min(0);

export const OperatorBanReceipt = z
  .strictObject({
    user_id: z.string().meta({ format: "uuid" }),
    banned: z.boolean(),
  })
  .meta({ id: "OperatorBanReceipt" });

export const OperatorWorkspaceMutationReceipt = z
  .strictObject({
    workspace_id: z.string().meta({ format: "uuid" }),
    status: z.enum(["active", "suspended"]),
    publishing_frozen: z.boolean(),
  })
  .meta({ id: "OperatorWorkspaceMutationReceipt" });

export const OperatorOverridesReceipt = OperatorEntitlementState.extend({
  workspace_id: z.string().meta({ format: "uuid" }),
}).meta({ id: "OperatorOverridesReceipt" });

export const searchOperatorUsers = defineQuery({
  base: "/operator/v1",
  method: "get",
  path: "/users/search",
  operationId: "searchOperatorUsers",
  summary: "Search users by email, ID, or social handle",
  description:
    "Returns matching users with their workspace memberships. The caller's search is recorded in the operator audit log. Requires a verified operator identity on the operator hostname.",
  params: noInput,
  query: operatorSearchQuery,
  status: 200,
  success: { description: "Matching users.", schema: OperatorUserSearchResponse },
  errors: [401, 403],
});

export const inspectOperatorUser = defineQuery({
  base: "/operator/v1",
  method: "get",
  path: "/users/{userId}",
  operationId: "inspectOperatorUser",
  summary: "Inspect a user across workspaces",
  description:
    "Returns the user, every workspace they belong to with plan tier, usage, connected channels, and recent failed publishes. The inspection is recorded in the operator audit log.",
  params: operatorUserParams,
  query: noInput,
  status: 200,
  success: { description: "User detail.", schema: OperatorUserDetail },
  errors: [401, 403, 404],
});

function operatorSearch(input: {
  description: string;
  operationId: string;
  path: `/${string}`;
  schema: z.ZodType<unknown>;
  successDescription: string;
  summary: string;
}) {
  return defineQuery({
    base: "/operator/v1",
    method: "get",
    path: input.path,
    operationId: input.operationId,
    summary: input.summary,
    description: input.description,
    params: noInput,
    query: operatorSearchQuery,
    status: 200,
    success: { description: input.successDescription, schema: input.schema },
    errors: [401, 403],
  });
}

export const searchOperatorWorkspaces = operatorSearch({
  description:
    "Returns matching workspaces with plan tier and moderation status. The caller's search is recorded in the operator audit log.",
  operationId: "searchOperatorWorkspaces",
  path: "/workspaces/search",
  schema: OperatorWorkspaceSearchResponse,
  successDescription: "Matching workspaces.",
  summary: "Search workspaces by name, ID, owner email, or social handle",
});

export const inspectOperatorWorkspace = defineQuery({
  base: "/operator/v1",
  method: "get",
  path: "/workspaces/{workspaceId}",
  operationId: "inspectOperatorWorkspace",
  summary: "Inspect a workspace",
  description:
    "Returns entitlements, live usage, members, connected channels, and recent failed publishes. The inspection is recorded in the operator audit log.",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace detail.", schema: OperatorWorkspaceDetail },
  errors: [401, 403, 404],
});

const WorkspaceReasonRequest = z
  .strictObject({ reason: operatorReason })
  .meta({ id: "OperatorReasonRequest" });

function operatorMutation<Params, Body, Success>(input: {
  body: z.ZodType<Body>;
  description: string;
  operationId: string;
  params: z.ZodType<Params>;
  path: `/${string}`;
  schema: z.ZodType<Success>;
  successDescription: string;
  summary: string;
}) {
  return defineMutation({
    base: "/operator/v1",
    method: "post",
    path: input.path,
    operationId: input.operationId,
    summary: input.summary,
    description: input.description,
    params: input.params,
    body: input.body,
    status: 200,
    success: { description: input.successDescription, schema: input.schema },
    errors: [400, 401, 403, 404, 409, 422, 429],
  });
}

export const banOperatorUser = operatorMutation({
  body: WorkspaceReasonRequest,
  description:
    "Sets the platform ban, records the internal suspension, revokes every active session immediately, and writes an audit entry with the reason.",
  operationId: "banOperatorUser",
  params: operatorUserParams,
  path: "/users/{userId}/ban",
  schema: OperatorBanReceipt,
  successDescription: "Banned user.",
  summary: "Ban a user and revoke their sessions",
});

export const unbanOperatorUser = defineMutation({
  base: "/operator/v1",
  method: "post",
  path: "/users/{userId}/unban",
  operationId: "unbanOperatorUser",
  summary: "Lift a platform ban",
  description:
    "Clears the platform ban and the internal suspension recorded for it, and writes an audit entry with the reason.",
  params: operatorUserParams,
  body: WorkspaceReasonRequest,
  status: 200,
  success: { description: "Unbanned user.", schema: OperatorBanReceipt },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

export const suspendOperatorWorkspace = operatorMutation({
  body: WorkspaceReasonRequest,
  description:
    "Marks the workspace suspended with the reason; mutations and publishes stop immediately in the API and the automation consumer.",
  operationId: "suspendOperatorWorkspace",
  params: workspaceParams,
  path: "/workspaces/{workspaceId}/suspend",
  schema: OperatorWorkspaceMutationReceipt,
  successDescription: "Suspended workspace.",
  summary: "Suspend a workspace",
});

export const unsuspendOperatorWorkspace = defineMutation({
  base: "/operator/v1",
  method: "post",
  path: "/workspaces/{workspaceId}/unsuspend",
  operationId: "unsuspendOperatorWorkspace",
  summary: "Lift a workspace suspension",
  description: "Returns a suspended workspace to active and writes an audit entry.",
  params: workspaceParams,
  body: WorkspaceReasonRequest,
  status: 200,
  success: { description: "Active workspace.", schema: OperatorWorkspaceMutationReceipt },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

const PublishingFreezeRequest = z
  .strictObject({ frozen: z.boolean(), reason: operatorReason })
  .meta({ id: "OperatorPublishingFreezeRequest" });

export const setOperatorPublishingFrozen = operatorMutation({
  body: PublishingFreezeRequest,
  description:
    "Sets publishing_frozen; publishing stops or resumes immediately in the API and the automation consumer.",
  operationId: "setOperatorPublishingFrozen",
  params: workspaceParams,
  path: "/workspaces/{workspaceId}/publishing-freeze",
  schema: OperatorWorkspaceMutationReceipt,
  successDescription: "Workspace publishing state.",
  summary: "Freeze or unfreeze publishing for a workspace",
});

const SetOverridesRequest = z
  .strictObject({
    reason: operatorReason,
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]).optional(),
    max_connected_accounts: nonNegativeInt.nullable().optional(),
    max_daily_publishes: nonNegativeInt.nullable().optional(),
    max_storage_bytes: nonNegativeInt.nullable().optional(),
  })
  .refine(
    (value) =>
      value.plan_tier !== undefined ||
      value.max_connected_accounts !== undefined ||
      value.max_daily_publishes !== undefined ||
      value.max_storage_bytes !== undefined,
    "At least one override field is required.",
  )
  .meta({ id: "OperatorSetOverridesRequest" });

export const setOperatorWorkspaceOverrides = operatorMutation({
  body: SetOverridesRequest,
  description:
    "Sets the plan tier and/or override limits; a null override clears it back to the base limit. Writes an audit entry with before/after state.",
  operationId: "setOperatorWorkspaceOverrides",
  params: workspaceParams,
  path: "/workspaces/{workspaceId}/overrides",
  schema: OperatorOverridesReceipt,
  successDescription: "Updated entitlements.",
  summary: "Apply or clear manual quota and plan overrides",
});

export const operatorManagementRoutes: RouteFamily = {
  tag: "Operator",
  prefix: "/operator/v1",
  pathParameters: {
    userId: "OperatorUserId",
    workspaceId: "WorkspaceIdPath",
  },
  workspaceHeader: false,
  externalSchemas: ["WorkspaceEntitlementLimits", "WorkspaceEntitlementOverrides"],
  operations: [
    searchOperatorUsers,
    inspectOperatorUser,
    searchOperatorWorkspaces,
    inspectOperatorWorkspace,
    banOperatorUser,
    unbanOperatorUser,
    suspendOperatorWorkspace,
    unsuspendOperatorWorkspace,
    setOperatorPublishingFrozen,
    setOperatorWorkspaceOverrides,
    listOperatorAuditEntries,
  ],
};
