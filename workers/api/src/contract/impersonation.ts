import { codePointLength, isUuid } from "@meltiply/domain";
import { z } from "zod";

import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { nullableTimestamp, timestamp } from "./workspace-shared";

const reasonRule = "reason must be at most 500 characters and is required.";

const impersonationReason = z
  .string({ error: "reason must be a string." })
  .trim()
  .refine(
    (value) =>
      value.length >= 1 && codePointLength(value) <= 500 && !/[\u0000-\u001f\u007f]/.test(value),
    reasonRule,
  );

const ImpersonateRequest = z
  .strictObject({ reason: impersonationReason })
  .meta({ id: "OperatorImpersonateRequest" });

export const OperatorImpersonationReceipt = z
  .strictObject({
    user_id: z.string().meta({ format: "uuid" }),
    auth_user_id: z.string(),
    email: z.string().meta({ format: "email" }),
    impersonated_by: z.string(),
    expires_at: timestamp,
    handoff_url: z.string().meta({ format: "uri" }).nullable(),
  })
  .meta({ id: "OperatorImpersonationReceipt" });

export type OperatorImpersonationReceiptBody = z.output<typeof OperatorImpersonationReceipt>;

export const impersonateOperatorUser = defineMutation({
  base: "/operator/v1",
  method: "post",
  path: "/users/{userId}/impersonate",
  operationId: "impersonateOperatorUser",
  summary: "Start audited impersonation of a user",
  description:
    "Creates a 30-minute impersonation session for the target user and writes an audit entry with the reason. Cloud deployments only. Opening the returned single-use link on the application host starts the impersonated browser session; the link is never stored in the audit log and is null on replay.",
  params: z.object({
    userId: z.string().refine(isUuid, "user_id must be a valid UUID.").meta({ format: "uuid" }),
  }),
  body: ImpersonateRequest,
  status: 200,
  success: { description: "Impersonation session.", schema: OperatorImpersonationReceipt },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

const ImpersonationStatus = z
  .strictObject({
    active: z.boolean(),
    impersonated_by: z.string().nullable(),
    expires_at: nullableTimestamp,
    return_url: z.string().meta({ format: "uri" }).nullable(),
  })
  .meta({ id: "ImpersonationStatus" });

export const getImpersonationStatus = defineQuery({
  method: "get",
  path: "/impersonation",
  operationId: "getImpersonationStatus",
  summary: "Read the current impersonation state",
  description:
    "Reports whether the caller's session is an operator impersonation session, for the persistent viewing banner. Inactive sessions report active=false. return_url is the operator console to go back to after exiting.",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Impersonation status.", schema: ImpersonationStatus },
  errors: [401, 403],
});

export type ImpersonationStatusBody = z.output<typeof ImpersonationStatus>;

const EndImpersonationReceipt = z
  .strictObject({ ended: z.boolean() })
  .meta({ id: "EndImpersonationReceipt" });

export const endImpersonation = defineMutation({
  method: "post",
  path: "/impersonation/end",
  operationId: "endImpersonation",
  summary: "End the current impersonation session",
  description:
    "Deletes the impersonation session and writes an audit entry. Idempotent: a non-impersonated session reports ended=false.",
  params: noInput,
  body: noInput,
  keyless: true,
  status: 200,
  success: { description: "Impersonation ended state.", schema: EndImpersonationReceipt },
  errors: [401, 403],
});

export const impersonationRoutes: RouteFamily = {
  tag: "Impersonation",
  prefix: "/impersonation",
  pathParameters: {},
  workspaceHeader: false,
  operations: [getImpersonationStatus, endImpersonation],
};
