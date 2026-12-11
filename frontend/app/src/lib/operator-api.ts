import type { components, paths } from "@meltiply/contracts/schema";
import createClient from "openapi-fetch";

import { ApiError } from "./api";
import { getApiBaseUrl } from "./env";
import { createMutationKey } from "./mutation-idempotency";

export type OperatorUserSearchResponse = components["schemas"]["OperatorUserSearchResponse"];
export type OperatorUserDetail = components["schemas"]["OperatorUserDetail"];
export type OperatorWorkspaceSearchResponse =
  components["schemas"]["OperatorWorkspaceSearchResponse"];
export type OperatorWorkspaceDetail = components["schemas"]["OperatorWorkspaceDetail"];
export type OperatorBanReceipt = components["schemas"]["OperatorBanReceipt"];
export type OperatorWorkspaceMutationReceipt =
  components["schemas"]["OperatorWorkspaceMutationReceipt"];
export type OperatorOverridesReceipt = components["schemas"]["OperatorOverridesReceipt"];
export type OperatorSetOverridesRequest = components["schemas"]["OperatorSetOverridesRequest"];
export type OperatorAuditListResponse = components["schemas"]["OperatorAuditListResponse"];
export type OperatorImpersonationReceipt = components["schemas"]["OperatorImpersonationReceipt"];

export interface OperatorSearchParams {
  limit?: number;
  offset?: number;
  q?: string;
}

export interface OperatorAuditParams {
  action?: string;
  limit?: number;
  offset?: number;
  userId?: string;
  workspaceId?: string;
}

type OperatorUserReasonPath =
  | "/operator/v1/users/{userId}/ban"
  | "/operator/v1/users/{userId}/unban";
type OperatorWorkspaceReasonPath =
  | "/operator/v1/workspaces/{workspaceId}/suspend"
  | "/operator/v1/workspaces/{workspaceId}/unsuspend";

let cachedClient: { baseUrl: string; value: ReturnType<typeof createOperatorClient> } | undefined;

function createOperatorClient() {
  return createClient<paths>({ baseUrl: getApiBaseUrl() });
}

function client() {
  const baseUrl = getApiBaseUrl();
  if (cachedClient?.baseUrl === baseUrl) return cachedClient.value;
  const value = createOperatorClient();
  cachedClient = { baseUrl, value };
  return value;
}

interface OperatorResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

async function unwrap<T>(result: OperatorResult<T>): Promise<T> {
  if (!result.response.ok || result.data === undefined) {
    throw new ApiError(result.response, result.error);
  }
  return result.data;
}

export async function searchOperatorUsers(
  params: OperatorSearchParams,
  signal?: AbortSignal,
): Promise<OperatorUserSearchResponse> {
  return unwrap(
    await client().GET("/operator/v1/users/search", { params: { query: params }, signal }),
  );
}

export async function inspectOperatorUser(
  userId: string,
  signal?: AbortSignal,
): Promise<OperatorUserDetail> {
  return unwrap(
    await client().GET("/operator/v1/users/{userId}", {
      params: { path: { userId } },
      signal,
    }),
  );
}

export async function searchOperatorWorkspaces(
  params: OperatorSearchParams,
  signal?: AbortSignal,
): Promise<OperatorWorkspaceSearchResponse> {
  return unwrap(
    await client().GET("/operator/v1/workspaces/search", {
      params: { query: params },
      signal,
    }),
  );
}

export async function inspectOperatorWorkspace(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<OperatorWorkspaceDetail> {
  return unwrap(
    await client().GET("/operator/v1/workspaces/{workspaceId}", {
      params: { path: { workspaceId } },
      signal,
    }),
  );
}

export async function listOperatorAuditEntries(
  params: OperatorAuditParams,
  signal?: AbortSignal,
): Promise<OperatorAuditListResponse> {
  return unwrap(await client().GET("/operator/v1/audit", { params: { query: params }, signal }));
}

async function operatorUserReason(
  path: OperatorUserReasonPath,
  userId: string,
  reason: string,
): Promise<OperatorBanReceipt> {
  return unwrap(
    await client().POST(path, {
      body: { reason },
      params: {
        header: { "Idempotency-Key": createMutationKey() },
        path: { userId },
      },
    }),
  );
}

export function banOperatorUser(userId: string, reason: string): Promise<OperatorBanReceipt> {
  return operatorUserReason("/operator/v1/users/{userId}/ban", userId, reason);
}

export function unbanOperatorUser(userId: string, reason: string): Promise<OperatorBanReceipt> {
  return operatorUserReason("/operator/v1/users/{userId}/unban", userId, reason);
}

async function operatorWorkspaceReason(
  path: OperatorWorkspaceReasonPath,
  workspaceId: string,
  reason: string,
): Promise<OperatorWorkspaceMutationReceipt> {
  return unwrap(
    await client().POST(path, {
      body: { reason },
      params: {
        header: { "Idempotency-Key": createMutationKey() },
        path: { workspaceId },
      },
    }),
  );
}

export function suspendOperatorWorkspace(
  workspaceId: string,
  reason: string,
): Promise<OperatorWorkspaceMutationReceipt> {
  return operatorWorkspaceReason(
    "/operator/v1/workspaces/{workspaceId}/suspend",
    workspaceId,
    reason,
  );
}

export function unsuspendOperatorWorkspace(
  workspaceId: string,
  reason: string,
): Promise<OperatorWorkspaceMutationReceipt> {
  return operatorWorkspaceReason(
    "/operator/v1/workspaces/{workspaceId}/unsuspend",
    workspaceId,
    reason,
  );
}

export async function setOperatorPublishingFrozen(
  workspaceId: string,
  frozen: boolean,
  reason: string,
): Promise<OperatorWorkspaceMutationReceipt> {
  return unwrap(
    await client().POST("/operator/v1/workspaces/{workspaceId}/publishing-freeze", {
      body: { frozen, reason },
      params: {
        header: { "Idempotency-Key": createMutationKey() },
        path: { workspaceId },
      },
    }),
  );
}

export async function setOperatorWorkspaceOverrides(
  workspaceId: string,
  body: OperatorSetOverridesRequest,
): Promise<OperatorOverridesReceipt> {
  return unwrap(
    await client().POST("/operator/v1/workspaces/{workspaceId}/overrides", {
      body,
      params: {
        header: { "Idempotency-Key": createMutationKey() },
        path: { workspaceId },
      },
    }),
  );
}

export async function impersonateOperatorUser(
  userId: string,
  reason: string,
): Promise<OperatorImpersonationReceipt> {
  return unwrap(
    await client().POST("/operator/v1/users/{userId}/impersonate", {
      body: { reason },
      params: {
        header: { "Idempotency-Key": createMutationKey() },
        path: { userId },
      },
    }),
  );
}
