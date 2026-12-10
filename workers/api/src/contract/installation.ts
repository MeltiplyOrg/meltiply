import { codePointLength } from "@meltiply/domain";
import { z } from "zod";

import { bodyUuid } from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { memberId, workspaceSchema } from "./workspaces";

const timestamp = z.string().nullable().meta({ format: "date-time" });

const InstallationSummary = z
  .strictObject({
    installation_owner_user_id: z.string().meta({ format: "uuid" }),
    seat_limit: z.int().min(1),
    seats_used: z.int().min(0),
    members_active: z.int().min(0),
    invitations_pending: z.int().min(0),
    workspace: z.lazy(() => workspaceSchema),
  })
  .meta({ id: "InstallationSummary" });

const AccountLifecycle = z
  .strictObject({
    user_id: z.string().meta({ format: "uuid" }),
    status: z.enum(["active", "suspended"]),
    suspended_at: timestamp,
    suspension_reason: z.string().nullable(),
  })
  .meta({ id: "AccountLifecycle" });

const reasonRule = "reason must be at most 500 characters.";

const SuspendMemberRequest = z
  .strictObject({
    reason: z
      .string({ error: "reason must be a string or null." })
      .refine((value) => codePointLength(value) <= 500, reasonRule)
      .nullable()
      .optional()
      .meta({ type: "string", maxLength: 500 }),
  })
  .meta({ id: "SuspendMemberRequest" });

const HardDeleteMemberRequest = z
  .strictObject({
    confirm_email: z
      .string({ error: "confirm_email must be a string." })
      .trim()
      .toLowerCase()
      .meta({ description: "Must match the member's email address.", format: "email" }),
  })
  .meta({ id: "HardDeleteMemberRequest" });

const OwnershipTransferRequest = z
  .strictObject({
    target_user_id: bodyUuid("target_user_id"),
    password: z.string({ error: "password must be a string." }).meta({
      description: "Current Owner's password, required to reauthenticate.",
      minLength: 1,
      maxLength: 128,
    }),
  })
  .meta({ id: "OwnershipTransferRequest" });

const OwnershipTransferResponse = z
  .strictObject({ installation_owner_user_id: z.string().meta({ format: "uuid" }) })
  .meta({ id: "OwnershipTransferResponse" });

const memberParams = z.object({ memberId });

export const getInstallation = defineQuery({
  method: "get",
  path: "/installation",
  operationId: "getInstallation",
  summary: "Read installation settings and Seat usage",
  description:
    "Returns the Seat limit, active members, pending invitations, and the\ncaller's active Workspace. Requires the Workspace Admin role or Installation\nOwnership.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Installation summary.", schema: InstallationSummary },
  errors: [401, 403],
});

export const suspendInstallationMember = defineMutation({
  method: "post",
  path: "/installation/members/{memberId}/suspend",
  operationId: "suspendInstallationMember",
  summary: "Suspend a member",
  description:
    "Immediately revokes every session and releases the member's Seat while\npreserving their membership and content attribution. Installation\nOwner only.\n",
  params: memberParams,
  body: SuspendMemberRequest,
  bodyOptional: true,
  status: 200,
  success: { description: "Suspended account state.", schema: AccountLifecycle },
  errors: [400, 401, 403, 404, 409, 429],
});

export const reactivateInstallationMember = defineMutation({
  method: "post",
  path: "/installation/members/{memberId}/reactivate",
  operationId: "reactivateInstallationMember",
  summary: "Reactivate a suspended member",
  description: "Restores sign-in when a Seat is free. Installation Owner only.\n",
  params: memberParams,
  body: noInput,
  status: 200,
  success: { description: "Active account state.", schema: AccountLifecycle },
  errors: [401, 403, 404, 409, 429],
});

export const deleteInstallationMember = defineMutation({
  method: "delete",
  path: "/installation/members/{memberId}",
  operationId: "deleteInstallationMember",
  summary: "Permanently delete a member account",
  description:
    "Removes the auth account, sessions, and membership while leaving\nWorkspace content intact. The confirmation email must match. The\nInstallation Owner cannot delete their own account. Owner only.\n",
  params: memberParams,
  body: HardDeleteMemberRequest,
  status: 204,
  success: { description: "Account deleted.", schema: noInput },
  errors: [400, 401, 403, 404, 409, 429],
});

export const transferInstallationOwnership = defineMutation({
  method: "post",
  path: "/installation/ownership-transfer",
  operationId: "transferInstallationOwnership",
  summary: "Transfer installation ownership",
  description:
    "Reauthenticates the current Owner with their password and transfers\nownership to an active Workspace Admin. The previous Owner remains a\nWorkspace Admin. Owner only.\n",
  params: noInput,
  body: OwnershipTransferRequest,
  status: 200,
  success: { description: "New Installation Owner.", schema: OwnershipTransferResponse },
  errors: [400, 401, 403, 409, 429],
});

export const installationRoutes: RouteFamily = {
  tag: "Installation",
  prefix: "/installation",
  excludedPrefixes: ["/installation/reporting"],
  pathParameters: { memberId: "MemberId" },
  workspaceHeader: false,
  operations: [
    getInstallation,
    suspendInstallationMember,
    reactivateInstallationMember,
    deleteInstallationMember,
    transferInstallationOwnership,
  ],
};
