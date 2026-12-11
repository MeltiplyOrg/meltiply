import { z } from "zod";

import { defineMutation, defineQuery, noInput, type ErrorStatus } from "./operation";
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

export const OperatorEntitlementState = z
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

const WorkspaceEntitlementUsage = z.strictObject({
  connected_accounts: nonNegativeInt,
  daily_publishes_today: nonNegativeInt,
  storage_bytes: nonNegativeInt,
});

const WorkspaceBilling = z
  .strictObject({
    configured: z.boolean().meta({
      description:
        "True only in cloud mode when hosted billing is configured on the\n" +
        "server. False in selfhost mode and whenever Polar is not set up.\n",
    }),
    polar_customer_id: z.string().nullable(),
    polar_subscription_id: z.string().nullable(),
    current_period_start: nullableTimestamp,
    current_period_end: nullableTimestamp,
    cancel_at_period_end: z.boolean(),
  })
  .meta({ id: "WorkspaceBilling" });

const WorkspaceEntitlements = z
  .strictObject({
    workspace_id: z.string().meta({ format: "uuid" }),
    deployment_mode: z.enum(["selfhost", "cloud"]),
    plan_tier: z.enum(["free", "trial", "pro", "team", "enterprise"]),
    subscription_status: z.enum(["none", "trialing", "active", "past_due", "canceled", "paused"]),
    billing: WorkspaceBilling,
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
    "Any workspace member may read it; Polar customer and subscription ids\n" +
    "are included only for workspace admins. In selfhost mode the limits\n" +
    "are informational only and never block operations.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace entitlements.", schema: WorkspaceEntitlements },
  errors: [401, 403, 404],
});

const CreateBillingCheckoutRequest = z
  .strictObject({
    plan_tier: z.enum(["pro", "team"]),
  })
  .meta({ id: "CreateBillingCheckoutRequest" });

const BillingSessionExpiry = z.strictObject({
  expires_at: nullableTimestamp,
});

const BillingCheckout = BillingSessionExpiry.extend({
  checkout_url: z.string().meta({ format: "uri" }),
}).meta({ id: "BillingCheckout" });

const BillingCustomerPortal = BillingSessionExpiry.extend({
  customer_portal_url: z.string().meta({ format: "uri" }),
}).meta({ id: "BillingCustomerPortal" });

const billingErrorStatuses = [400, 401, 403, 404, 422, 429, 502, 503] as const;

function defineBillingMutation<Body, Success>(input: {
  readonly body: z.ZodType<Body>;
  readonly description: string;
  readonly errors: readonly ErrorStatus[];
  readonly operationId: string;
  readonly path: `/${string}`;
  readonly successDescription: string;
  readonly successSchema: z.ZodType<Success>;
  readonly summary: string;
}) {
  return defineMutation({
    method: "post",
    path: input.path,
    operationId: input.operationId,
    summary: input.summary,
    description: input.description,
    params: workspaceParams,
    body: input.body,
    status: 201,
    success: { description: input.successDescription, schema: input.successSchema },
    errors: input.errors,
  });
}

export const createBillingCheckout = defineBillingMutation({
  operationId: "createBillingCheckout",
  path: "/workspaces/{workspaceId}/billing/checkout",
  summary: "Start Polar Checkout for a plan upgrade",
  description:
    "Creates a Polar Checkout session for the addressed workspace and the\n" +
    "requested plan, linked to the workspace as the Polar customer. The\n" +
    "caller is redirected to checkout_url to pay. Requires the Workspace\n" +
    "Admin role. Cloud mode only: in selfhost mode, and when hosted billing\n" +
    "is not configured, this operation is unavailable. Access changes only\n" +
    "after Polar confirms payment through its webhook, never on return from\n" +
    "the checkout page.\n",
  body: CreateBillingCheckoutRequest,
  successDescription: "Polar Checkout session.",
  successSchema: BillingCheckout,
  errors: billingErrorStatuses,
});

export const createBillingCustomerPortal = defineBillingMutation({
  operationId: "createBillingCustomerPortal",
  path: "/workspaces/{workspaceId}/billing/portal",
  summary: "Open the Polar customer portal for the workspace",
  description:
    "Creates a Polar customer session for the addressed workspace and\n" +
    "returns customer_portal_url, where the workspace manages invoices,\n" +
    "payment methods, and cancellation. Requires the Workspace Admin role.\n" +
    "Cloud mode only. Returns 409 until the workspace has a Polar customer\n" +
    "(created by its first checkout).\n",
  body: noInput,
  successDescription: "Polar customer portal session.",
  successSchema: BillingCustomerPortal,
  errors: [...billingErrorStatuses, 409],
});
