import { z } from "zod";

import { BrandProfileColor } from "./brand-profiles";
import { integerQuery, offsetQuery, textQuery } from "./fields";
import { defineQuery } from "./operation";
import { nullableTimestamp, timestamp, WorkspaceRole, workspaceParams } from "./workspace-shared";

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
