import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { integerQuery, offsetQuery, textQuery } from "./fields";
import { defineQuery, noInput } from "./operation";
import { timestamp } from "./workspace-shared";

const auditLimit = integerQuery(
  "limit",
  { maximum: 100, minimum: 1 },
  z.int().min(1).max(100).default(50),
);

const OperatorAuditEntry = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    actor: z.strictObject({
      subject: z.string(),
      email: z.string().meta({ format: "email" }),
    }),
    action: z.string(),
    target_type: z.string(),
    target_id: z.string().meta({ format: "uuid" }),
    target_user_id: z.string().meta({ format: "uuid" }).nullable(),
    target_workspace_id: z.string().meta({ format: "uuid" }).nullable(),
    reason: z.string(),
    before_state: z.object({}).loose().nullable(),
    after_state: z.object({}).loose(),
    request_id: z.string(),
    created_at: timestamp,
  })
  .meta({ id: "OperatorAuditEntry" });

const OperatorAuditListResponse = z
  .strictObject({
    entries: z.array(OperatorAuditEntry),
    has_more: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: "OperatorAuditListResponse" });

const operatorAuditQuery = z.object({
  limit: auditLimit,
  offset: offsetQuery,
  userId: z
    .string()
    .refine(isUuid, "userId must be a valid UUID.")
    .meta({ format: "uuid" })
    .optional(),
  workspaceId: z
    .string()
    .refine(isUuid, "workspaceId must be a valid UUID.")
    .meta({ format: "uuid" })
    .optional(),
  action: textQuery("action", 100, "Exact audit action identifier."),
});

export const listOperatorAuditEntries = defineQuery({
  base: "/operator/v1",
  method: "get",
  path: "/audit",
  operationId: "listOperatorAuditEntries",
  summary: "Read the operator audit log",
  description:
    "Returns operator audit entries newest first, optionally filtered by target user, target workspace, or action. Entry summaries never contain secrets or user content. Requires a verified operator identity on the operator hostname.",
  params: noInput,
  query: operatorAuditQuery,
  status: 200,
  success: { description: "Audit entries.", schema: OperatorAuditListResponse },
  errors: [401, 403],
});

export type OperatorAuditListResponseBody = z.output<typeof OperatorAuditListResponse>;
