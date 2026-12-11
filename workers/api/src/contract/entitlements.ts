import { z } from "zod";

import { defineQuery, noInput } from "./operation";
import { nullableTimestamp, workspaceParams } from "./workspace-shared";

const nonNegativeInt = z.int().min(0);

export const WorkspaceEntitlementLimits = z.strictObject({
  connected_accounts: nonNegativeInt,
  daily_publishes: nonNegativeInt,
  storage_bytes: nonNegativeInt,
});

export const WorkspaceEntitlementOverrides = z.strictObject({
  connected_accounts: nonNegativeInt.nullable(),
  daily_publishes: nonNegativeInt.nullable(),
  storage_bytes: nonNegativeInt.nullable(),
});

const WorkspaceEntitlementUsage = z.strictObject({
  connected_accounts: nonNegativeInt,
  daily_publishes_today: nonNegativeInt,
  storage_bytes: nonNegativeInt,
});

const WorkspaceEntitlements = z
  .strictObject({
    workspace_id: z.string().meta({ format: "uuid" }),
    deployment_mode: z.enum(["selfhost", "cloud"]),
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    subscription_status: z.enum(["none", "trialing", "active", "past_due", "canceled"]),
    status: z.enum(["active", "suspended"]),
    publishing_frozen: z.boolean(),
    suspended_at: nullableTimestamp,
    suspension_reason: z.string().nullable(),
    limits: WorkspaceEntitlementLimits,
    overrides: WorkspaceEntitlementOverrides,
    usage: WorkspaceEntitlementUsage,
  })
  .meta({ id: "WorkspaceEntitlements" });

export const getWorkspaceEntitlements = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/entitlements",
  operationId: "getWorkspaceEntitlements",
  summary: "Read workspace plan, limits, usage, and moderation status",
  description:
    "Returns the workspace plan tier, subscription status, effective limits\n" +
    "(a manual override wins over the base limit), live usage for connected\n" +
    "accounts, today's publishes and R2 storage, and moderation state.\n" +
    "Any workspace member may read it. In selfhost mode the limits are\n" +
    "informational only and never block operations.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace entitlements.", schema: WorkspaceEntitlements },
  errors: [401, 403, 404],
});
