import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { BrandProfileColor } from "./brand-profiles";
import { integerQuery, offsetQuery, textQuery } from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const controlCharacters = /[\x00-\x1F\x7F]/;

const timestamp = z.string().meta({ format: "date-time" });
const nullableTimestamp = z.string().nullable().meta({ format: "date-time" });

const WorkspaceRole = z
  .enum(["admin", "editor", "viewer"], { error: "role must be admin, editor, or viewer." })
  .meta({ id: "WorkspaceRole" });

const WorkspaceInvitationStatus = z
  .enum(["pending", "accepted", "revoked", "expired"])
  .meta({ id: "WorkspaceInvitationStatus" });

const Workspace = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string(),
    slug: z.string(),
    role: z
      .lazy(() => WorkspaceRole)
      .meta({ description: "Caller's membership role in this workspace." }),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "Workspace" });

export const workspaceSchema = Workspace;

const WorkspaceMember = z
  .strictObject({
    user_id: z.string().meta({
      description: "Internal user UUID; the memberId path parameter.",
      format: "uuid",
    }),
    email: z.string().meta({ format: "email" }),
    display_name: z.string().nullable(),
    avatar_url: z.string().nullable().meta({ format: "uri" }),
    role: z.lazy(() => WorkspaceRole),
    status: z.enum(["active", "suspended"]),
    suspended_at: nullableTimestamp,
    is_installation_owner: z.boolean(),
    created_at: z.string().meta({ description: "Membership join date.", format: "date-time" }),
    updated_at: timestamp,
  })
  .meta({ id: "WorkspaceMember" });

const WorkspaceMemberListResponse = z
  .strictObject({ members: z.array(WorkspaceMember) })
  .meta({ id: "WorkspaceMemberListResponse" });

const WorkspaceInvitation = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    org_id: z.string().meta({ format: "uuid" }),
    email: z.string().meta({ format: "email" }),
    role: z.lazy(() => WorkspaceRole),
    status: z.lazy(() => WorkspaceInvitationStatus),
    expires_at: timestamp,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "WorkspaceInvitation" });

const WorkspaceInvitationListResponse = z
  .strictObject({ invitations: z.array(WorkspaceInvitation) })
  .meta({ id: "WorkspaceInvitationListResponse" });

const InvitationPreview = z
  .strictObject({
    email: z.string().meta({ format: "email" }),
    role: z.lazy(() => WorkspaceRole),
    status: z.lazy(() => WorkspaceInvitationStatus),
    expires_at: timestamp,
    workspace_name: z.string(),
  })
  .meta({ id: "InvitationPreview" });

const AcceptWorkspaceInvitationResponse = z
  .strictObject({ workspace: z.lazy(() => Workspace), member: z.lazy(() => WorkspaceMember) })
  .meta({ id: "AcceptWorkspaceInvitationResponse" });

const nameRule = "name must contain 1 to 200 characters without control characters.";
const slugRule = "slug must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ and be at most 100 characters.";

const UpdateWorkspaceRequest = z
  .strictObject({
    name: z
      .string({ error: "name must be a string." })
      .trim()
      .refine(
        (value) => value.length >= 1 && value.length <= 200 && !controlCharacters.test(value),
        nameRule,
      )
      .meta({ minLength: 1, maxLength: 200 })
      .optional(),
    slug: z
      .string({
        error: (issue) => (issue.input === null ? slugRule : "slug must be a string or null."),
      })
      .min(1, slugRule)
      .max(100, slugRule)
      .regex(SLUG_PATTERN, slugRule)
      .optional(),
  })
  .refine((value) => value.name !== undefined || value.slug !== undefined, {
    error: "At least one of name or slug is required.",
  })
  .meta({ id: "UpdateWorkspaceRequest", minProperties: 1 });

const emailRule = "email must be a valid email address.";

const CreateWorkspaceInvitationRequest = z
  .strictObject({
    email: z
      .string({ error: emailRule })
      .trim()
      .toLowerCase()
      .refine(
        (value) => value.length >= 1 && value.length <= 320 && EMAIL_PATTERN.test(value),
        emailRule,
      )
      .meta({ format: "email" }),
    role: z
      .lazy(() => WorkspaceRole)
      .meta({
        description:
          "Editor or Viewer for Workspace Admins; only the Installation Owner\nmay invite an Admin.\n",
      }),
  })
  .meta({ id: "CreateWorkspaceInvitationRequest" });

const UpdateWorkspaceMemberRequest = z
  .strictObject({ role: z.lazy(() => WorkspaceRole) })
  .meta({ id: "UpdateWorkspaceMemberRequest" });

const AuditState = z
  .strictObject({
    account_id: z.string().optional(),
    brand_profile_id: z.string().optional(),
    color: BrandProfileColor.optional(),
    created_at: timestamp.optional(),
    deleted_at: nullableTimestamp.optional(),
    description: z.string().nullable().optional(),
    email: z.string().meta({ format: "email" }).optional(),
    id: z.string().optional(),
    name: z.string().optional(),
    org_id: z.string().meta({ format: "uuid" }).optional(),
    owner_user_id: z.string().meta({ format: "uuid" }).optional(),
    platform: z.string().optional(),
    purge_at: nullableTimestamp.optional(),
    reason: z.string().nullable().optional(),
    role: z.lazy(() => WorkspaceRole).optional(),
    slug: z.string().optional(),
    status: z.enum(["active", "suspended"]).optional(),
    updated_at: timestamp.optional(),
  })
  .meta({ id: "AuditState" });

const AuditEntry = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    actor: z.strictObject({
      email: z.string().meta({ format: "email" }),
      display_name: z.string().nullable(),
    }),
    action: z.string(),
    target_type: z.string(),
    target_id: z.string(),
    before: z.lazy(() => AuditState).nullable(),
    after: z.lazy(() => AuditState).nullable(),
    request_id: z.string(),
    created_at: timestamp,
  })
  .meta({ id: "AuditEntry" });

const AuditListResponse = z
  .strictObject({
    entries: z.array(AuditEntry),
    has_more: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: "AuditListResponse" });

const workspaceId = z.string().refine(isUuid, "workspace_id must be a valid UUID.").meta({
  description:
    "Workspace UUID addressed by this lifecycle operation. The server\nresolves the caller's membership and role for this workspace; the\nX-Workspace-ID header is not used on workspace lifecycle routes.\n",
  format: "uuid",
});
const invitationId = z
  .string()
  .refine(isUuid, "invitation_id must be a valid UUID.")
  .meta({ format: "uuid" });
export const memberId = z.string().refine(isUuid, "member_id must be a valid UUID.").meta({
  description: "UUID of the member's user within the addressed workspace.",
  format: "uuid",
});
const invitationToken = z
  .string()
  .refine(
    (value) => value.length >= 16 && value.length <= 255,
    "A valid invitation token is required.",
  )
  .meta({
    description: "Single-use invitation token from the invitation email link.",
    minLength: 16,
    maxLength: 255,
  });

const workspaceParams = z.object({ workspaceId });
const invitationParams = z.object({ workspaceId, invitationId });
const memberParams = z.object({ workspaceId, memberId });
const tokenParams = z.object({ token: invitationToken });

const auditLimit = integerQuery(
  "limit",
  { maximum: 100, minimum: 1 },
  z.int().min(1).max(100).default(50),
);

const auditQuery = z.object({
  limit: auditLimit,
  offset: offsetQuery,
  q: textQuery(
    "q",
    100,
    "Case-insensitive substring matched against the action, the actor's email\nor display name, and the target id.\n",
  ),
  action: textQuery("action", 100, "Exact action identifier, for example `member.role_changed`."),
  target_type: textQuery(
    "target_type",
    64,
    "Exact target type, for example `member` or `invitation`.",
  ),
});

export const updateWorkspace = defineMutation({
  method: "patch",
  path: "/workspaces/{workspaceId}",
  operationId: "updateWorkspace",
  summary: "Rename or re-slug a workspace",
  description:
    "Updates workspace display fields. Requires the admin role in the\naddressed shared Workspace.\n",
  params: workspaceParams,
  body: UpdateWorkspaceRequest,
  status: 200,
  success: { description: "Updated workspace.", schema: Workspace },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

export const listWorkspaceInvitations = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/invitations",
  operationId: "listWorkspaceInvitations",
  summary: "List pending invitations",
  description:
    "Returns pending, unexpired invitations in reverse creation order.\nRequires the Workspace Admin role.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Pending invitations.", schema: WorkspaceInvitationListResponse },
  errors: [401, 403, 404],
});

export const createWorkspaceInvitation = defineMutation({
  method: "post",
  path: "/workspaces/{workspaceId}/invitations",
  operationId: "createWorkspaceInvitation",
  summary: "Invite a member to a team workspace",
  description:
    "Creates a pending invitation and delivers the acceptance link through\nthe configured transactional email provider. Requires the admin role,\nand at most one pending invitation may exist per workspace and email.\n",
  params: workspaceParams,
  body: CreateWorkspaceInvitationRequest,
  status: 201,
  success: { description: "Pending invitation.", schema: WorkspaceInvitation },
  errors: [400, 401, 403, 404, 409, 422, 429, 502, 503],
});

export const revokeWorkspaceInvitation = defineMutation({
  method: "delete",
  path: "/workspaces/{workspaceId}/invitations/{invitationId}",
  operationId: "revokeWorkspaceInvitation",
  summary: "Revoke a pending invitation",
  description:
    "Marks a pending invitation revoked so its token can no longer be\naccepted. Requires the admin role in the addressed workspace.\n",
  params: invitationParams,
  body: noInput,
  status: 204,
  success: { description: "Invitation revoked or prior revocation replayed.", schema: noInput },
  errors: [401, 403, 404, 409, 429],
});

export const resendWorkspaceInvitation = defineMutation({
  method: "post",
  path: "/workspaces/{workspaceId}/invitations/{invitationId}/resend",
  operationId: "resendWorkspaceInvitation",
  summary: "Resend a pending invitation",
  description:
    "Rotates the invitation token, extends the expiry by seven days, and\ndelivers a fresh acceptance link. The previous link stops working.\nRequires the Workspace Admin role.\n",
  params: invitationParams,
  body: noInput,
  status: 200,
  success: { description: "Reissued pending invitation.", schema: WorkspaceInvitation },
  errors: [401, 403, 404, 409, 429, 502, 503],
  gone: "Invitation has been revoked.",
});

export const getWorkspaceInvitation = defineQuery({
  method: "get",
  path: "/workspace-invitations/{token}",
  operationId: "getWorkspaceInvitation",
  summary: "Inspect an invitation token",
  description:
    "Returns the invited email, role, Workspace name, and lifecycle status\nso the acceptance page can render before the visitor signs in. Token\npossession is the credential; no account is required.\n",
  params: tokenParams,
  query: noInput,
  status: 200,
  success: { description: "Invitation preview.", schema: InvitationPreview },
  errors: [404, 429],
});

export const acceptWorkspaceInvitation = defineMutation({
  method: "post",
  path: "/workspace-invitations/{token}/accept",
  operationId: "acceptWorkspaceInvitation",
  summary: "Accept a workspace invitation",
  description:
    "Consumes a pending invitation token and atomically creates the\ncaller's membership in the invited workspace. The invitation token is\nthe idempotency credential; replayed acceptance returns the existing\nmembership.\n",
  params: tokenParams,
  body: noInput,
  keyless: true,
  status: 200,
  success: {
    description: "Accepted membership and its workspace.",
    schema: AcceptWorkspaceInvitationResponse,
  },
  errors: [400, 401, 403, 404, 409, 429],
  gone: "Invitation has been revoked or has expired.",
});

export const listWorkspaceMembers = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/members",
  operationId: "listWorkspaceMembers",
  summary: "List workspace members",
  description:
    "Returns every member with role, status, and join date. Requires the\nWorkspace Admin role.\n",
  params: workspaceParams,
  query: noInput,
  status: 200,
  success: { description: "Workspace members.", schema: WorkspaceMemberListResponse },
  errors: [401, 403, 404],
});

export const updateWorkspaceMember = defineMutation({
  method: "patch",
  path: "/workspaces/{workspaceId}/members/{memberId}",
  operationId: "updateWorkspaceMember",
  summary: "Change a member's role",
  description:
    "Updates a member's role in the addressed workspace. Requires the admin\nrole; the last remaining admin cannot be demoted.\n",
  params: memberParams,
  body: UpdateWorkspaceMemberRequest,
  status: 200,
  success: { description: "Updated membership.", schema: WorkspaceMember },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

export const removeWorkspaceMember = defineMutation({
  method: "delete",
  path: "/workspaces/{workspaceId}/members/{memberId}",
  operationId: "removeWorkspaceMember",
  summary: "Remove a member from a workspace",
  description:
    "Removes the membership row, severing the member's access to the\nworkspace. Requires the admin role, except that any member may remove\ntheir own membership; the last remaining admin cannot be removed.\n",
  params: memberParams,
  body: noInput,
  status: 204,
  success: { description: "Member removed or prior removal replayed.", schema: noInput },
  errors: [401, 403, 404, 409, 429],
});

export const listWorkspaceAudit = defineQuery({
  method: "get",
  path: "/workspaces/{workspaceId}/audit",
  operationId: "listWorkspaceAudit",
  summary: "Read the workspace audit trail",
  description:
    "Returns administrative Audit entries in reverse chronological order.\nRequires the Workspace Admin role or Installation Ownership.\n",
  params: workspaceParams,
  query: auditQuery,
  queryComponents: {
    limit: "AuditLimit",
    offset: "Offset",
    q: "AuditSearch",
    action: "AuditAction",
    target_type: "AuditTargetType",
  },
  validationOrder: ["limit", "offset", "action", "target_type", "q"],
  status: 200,
  success: { description: "Audit entries.", schema: AuditListResponse },
  errors: [401, 403, 404],
});

export const workspaceRoutes: RouteFamily = {
  tag: "Workspaces",
  prefix: "/workspaces",
  additionalPrefixes: ["/workspace-invitations"],
  pathParameters: {
    workspaceId: "WorkspaceIdPath",
    invitationId: "InvitationId",
    memberId: "MemberId",
    token: "InvitationToken",
  },
  workspaceHeader: false,
  operations: [
    updateWorkspace,
    listWorkspaceInvitations,
    createWorkspaceInvitation,
    revokeWorkspaceInvitation,
    resendWorkspaceInvitation,
    getWorkspaceInvitation,
    acceptWorkspaceInvitation,
    listWorkspaceMembers,
    updateWorkspaceMember,
    removeWorkspaceMember,
    listWorkspaceAudit,
  ],
};
