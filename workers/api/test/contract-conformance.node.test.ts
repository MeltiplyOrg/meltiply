import type { JwtIdentity } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import type { EffectTransactionClient } from "@meltiply/database";
import type { PublishingQueueApiService } from "../src/publishing-queue-service";
import type { PublishingPreferencesApiService } from "../src/publishing-preferences-service";
import { TokenCipher } from "@meltiply/secrets";
import { ContractValidator } from "@meltiply/contracts/test-support";
import { ProviderRegistry } from "@meltiply/providers";
import { Effect } from "effect";
import type { Hono } from "hono";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import YAML from "yaml";
import { fakeEnv, fakeOAuthStateNamespace, fakeR2Bucket } from "../test-support/fakes";

const {
  registerInstallationRoutes,
  registerOnboardingRoutes,
  registerReportingRoutes,
  registerWorkspaceLifecycleRoutes,
  withTenantTransactionEffect,
} = vi.hoisted(() => ({
  registerInstallationRoutes: vi.fn(),
  registerOnboardingRoutes: vi.fn(),
  registerReportingRoutes: vi.fn(),
  registerWorkspaceLifecycleRoutes: vi.fn(),
  withTenantTransactionEffect: vi.fn(),
}));
vi.mock("../src/workspace-lifecycle", () => ({
  registerWorkspaceLifecycleRoutes,
}));
vi.mock("../src/installation-routes", () => ({
  registerInstallationRoutes,
}));
vi.mock("../src/onboarding", () => ({
  registerOnboardingRoutes,
}));
vi.mock("../src/reporting-routes", () => ({
  registerReportingRoutes,
}));
vi.mock("../src/database", () => ({ withTenantTransactionEffect }));

import { createApiApp } from "../src/app";
import type { AssetApiService } from "../src/asset-types";
import type { BrandProfileApiService } from "../src/brand-profile-service";
import type { PostApiService } from "../src/post-types";
import { CoreApiError } from "../src/api-errors";
import { type CoreApiService } from "../src/core-types";
import type { ApiWorkerEnvironment } from "../src/bindings";
interface ExampleResponse {
  body?: unknown;
  headers?: Record<string, string>;
  status: number;
}

interface OperationExample {
  errors: ExampleResponse[];
  request?: unknown;
  success: ExampleResponse;
}

interface OperationCatalog {
  operations: Record<string, OperationExample>;
}

interface ConformanceCase {
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  operationId: string;
  path: string;
}

interface RuntimeContractCase {
  expected_content_type: string;
  expected_status: number;
  json_subset?: Record<string, unknown>;
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  name: string;
  path: string;
}

interface RuntimeContractManifest {
  cases: RuntimeContractCase[];
  version: number;
}

const catalogPath = fileURLToPath(
  new URL("../../../packages/contracts/examples/operations.yaml", import.meta.url),
);
const catalog = YAML.parse(readFileSync(catalogPath, "utf8"), {
  merge: true,
}) as OperationCatalog;
const parityManifestPath = fileURLToPath(
  new URL("../../../packages/contracts/examples/runtime-contract-cases.json", import.meta.url),
);
const parsedParityManifest: unknown = JSON.parse(readFileSync(parityManifestPath, "utf8"));
if (
  typeof parsedParityManifest !== "object" ||
  parsedParityManifest === null ||
  !("cases" in parsedParityManifest) ||
  !Array.isArray(parsedParityManifest.cases)
) {
  throw new TypeError("runtime-contract-cases.json must export a cases array");
}
const parityManifest = parsedParityManifest as RuntimeContractManifest;

const cases: ConformanceCase[] = [
  { method: "GET", operationId: "getHealth", path: "/api/v1/health" },
  { method: "GET", operationId: "getReadiness", path: "/api/v1/ready" },
  { method: "GET", operationId: "getSetupStatus", path: "/api/auth/setup-status" },
  { method: "POST", operationId: "resendVerification", path: "/api/auth/send-verification-email" },
  { method: "POST", operationId: "enableTwoFactor", path: "/api/auth/two-factor/enable" },
  { method: "POST", operationId: "disableTwoFactor", path: "/api/auth/two-factor/disable" },
  {
    method: "POST",
    operationId: "generateBackupCodes",
    path: "/api/auth/two-factor/generate-backup-codes",
  },
  { method: "POST", operationId: "verifyTotp", path: "/api/auth/two-factor/verify-totp" },
  {
    method: "POST",
    operationId: "verifyBackupCode",
    path: "/api/auth/two-factor/verify-backup-code",
  },
  {
    method: "POST",
    operationId: "signInWithEmail",
    path: "/api/auth/sign-in/email",
  },
  {
    method: "POST",
    operationId: "signUpWithEmail",
    path: "/api/auth/sign-up/email",
  },
  { method: "POST", operationId: "signOut", path: "/api/auth/sign-out" },
  {
    method: "GET",
    operationId: "getAuthSession",
    path: "/api/auth/get-session",
  },
  {
    method: "POST",
    operationId: "requestPasswordReset",
    path: "/api/auth/request-password-reset",
  },
  {
    method: "POST",
    operationId: "resetPassword",
    path: "/api/auth/reset-password",
  },
  {
    method: "GET",
    operationId: "verifyEmail",
    path: "/api/auth/verify-email",
  },
  {
    method: "POST",
    operationId: "changePassword",
    path: "/api/auth/change-password",
  },
  {
    method: "PATCH",
    operationId: "updateWorkspace",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001",
  },
  { method: "GET", operationId: "listMyWorkspaces", path: "/api/v1/workspaces" },
  { method: "GET", operationId: "searchOperatorUsers", path: "/operator/v1/users/search" },
  { method: "GET", operationId: "listOperatorAuditEntries", path: "/operator/v1/audit" },
  { method: "GET", operationId: "getImpersonationStatus", path: "/api/v1/impersonation" },
  { method: "POST", operationId: "endImpersonation", path: "/api/v1/impersonation/end" },
  {
    method: "POST",
    operationId: "impersonateOperatorUser",
    path: "/operator/v1/users/00000000-0000-4000-8000-000000000101/impersonate",
  },
  {
    method: "GET",
    operationId: "inspectOperatorUser",
    path: "/operator/v1/users/00000000-0000-4000-8000-000000000101",
  },
  {
    method: "GET",
    operationId: "searchOperatorWorkspaces",
    path: "/operator/v1/workspaces/search",
  },
  {
    method: "GET",
    operationId: "inspectOperatorWorkspace",
    path: "/operator/v1/workspaces/00000000-0000-4000-8000-000000000001",
  },
  {
    method: "POST",
    operationId: "banOperatorUser",
    path: "/operator/v1/users/00000000-0000-4000-8000-000000000101/ban",
  },
  {
    method: "POST",
    operationId: "unbanOperatorUser",
    path: "/operator/v1/users/00000000-0000-4000-8000-000000000101/unban",
  },
  {
    method: "POST",
    operationId: "suspendOperatorWorkspace",
    path: "/operator/v1/workspaces/00000000-0000-4000-8000-000000000001/suspend",
  },
  {
    method: "POST",
    operationId: "unsuspendOperatorWorkspace",
    path: "/operator/v1/workspaces/00000000-0000-4000-8000-000000000001/unsuspend",
  },
  {
    method: "POST",
    operationId: "setOperatorPublishingFrozen",
    path: "/operator/v1/workspaces/00000000-0000-4000-8000-000000000001/publishing-freeze",
  },
  {
    method: "POST",
    operationId: "setOperatorWorkspaceOverrides",
    path: "/operator/v1/workspaces/00000000-0000-4000-8000-000000000001/overrides",
  },
  {
    method: "GET",
    operationId: "listWorkspaceMembers",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/members",
  },
  {
    method: "GET",
    operationId: "listWorkspaceInvitations",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/invitations",
  },
  {
    method: "POST",
    operationId: "createWorkspaceInvitation",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/invitations",
  },
  {
    method: "POST",
    operationId: "resendWorkspaceInvitation",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/invitations/00000000-0000-4000-8000-000000000601/resend",
  },
  {
    method: "DELETE",
    operationId: "revokeWorkspaceInvitation",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/invitations/00000000-0000-4000-8000-000000000601",
  },
  {
    method: "GET",
    operationId: "getWorkspaceInvitation",
    path: "/api/v1/workspace-invitations/invitation-token-alpha",
  },
  {
    method: "POST",
    operationId: "acceptWorkspaceInvitation",
    path: "/api/v1/workspace-invitations/invitation-token-alpha/accept",
  },
  {
    method: "PATCH",
    operationId: "updateWorkspaceMember",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/members/00000000-0000-4000-8000-000000000012",
  },
  {
    method: "DELETE",
    operationId: "removeWorkspaceMember",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/members/00000000-0000-4000-8000-000000000012",
  },
  {
    method: "GET",
    operationId: "getInstallation",
    path: "/api/v1/installation",
  },
  {
    method: "POST",
    operationId: "suspendInstallationMember",
    path: "/api/v1/installation/members/00000000-0000-4000-8000-000000000012/suspend",
  },
  {
    method: "POST",
    operationId: "reactivateInstallationMember",
    path: "/api/v1/installation/members/00000000-0000-4000-8000-000000000012/reactivate",
  },
  {
    method: "DELETE",
    operationId: "deleteInstallationMember",
    path: "/api/v1/installation/members/00000000-0000-4000-8000-000000000012",
  },
  {
    method: "POST",
    operationId: "transferInstallationOwnership",
    path: "/api/v1/installation/ownership-transfer",
  },
  { method: "GET", operationId: "getOnboarding", path: "/api/v1/onboarding" },
  { method: "PATCH", operationId: "saveOnboarding", path: "/api/v1/onboarding" },
  { method: "POST", operationId: "completeOnboarding", path: "/api/v1/onboarding/complete" },
  {
    method: "GET",
    operationId: "listWorkspaceAudit",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/audit",
  },
  {
    method: "GET",
    operationId: "getWorkspaceEntitlements",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/entitlements",
  },
  {
    method: "POST",
    operationId: "createBillingCheckout",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/billing/checkout",
  },
  {
    method: "POST",
    operationId: "createBillingCustomerPortal",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/billing/portal",
  },
  {
    method: "GET",
    operationId: "exportWorkspaceData",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/export",
  },
  {
    method: "POST",
    operationId: "deleteWorkspace",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/deletion",
  },
  {
    method: "GET",
    operationId: "getWorkspaceDeletion",
    path: "/api/v1/workspaces/00000000-0000-4000-8000-000000000001/deletion",
  },
  {
    method: "POST",
    operationId: "deleteCurrentAccount",
    path: "/api/v1/users/me/deletion",
  },
  {
    method: "GET",
    operationId: "getCurrentAccountDeletion",
    path: "/api/v1/users/me/deletion",
  },
  {
    method: "GET",
    operationId: "listBrandProfiles",
    path: "/api/v1/brand-profiles",
  },
  {
    method: "POST",
    operationId: "createBrandProfile",
    path: "/api/v1/brand-profiles",
  },
  {
    method: "GET",
    operationId: "listDeletedBrandProfiles",
    path: "/api/v1/brand-profiles/deleted",
  },
  {
    method: "GET",
    operationId: "getBrandProfile",
    path: "/api/v1/brand-profiles/00000000-0000-4000-8000-000000000111",
  },
  {
    method: "PATCH",
    operationId: "updateBrandProfile",
    path: "/api/v1/brand-profiles/00000000-0000-4000-8000-000000000111",
  },
  {
    method: "DELETE",
    operationId: "deleteBrandProfile",
    path: "/api/v1/brand-profiles/00000000-0000-4000-8000-000000000111",
  },
  {
    method: "POST",
    operationId: "restoreBrandProfile",
    path: "/api/v1/brand-profiles/00000000-0000-4000-8000-000000000111/restore",
  },
  { method: "GET", operationId: "getCurrentUser", path: "/api/v1/users/me" },
  {
    method: "GET",
    operationId: "listPlatformCapabilities",
    path: "/api/v1/platforms/capabilities",
  },
  {
    method: "GET",
    operationId: "listPlatformAccounts",
    path: "/api/v1/platforms",
  },
  {
    method: "GET",
    operationId: "getPlatformPublishingRequirements",
    path: "/api/v1/platforms/00000000-0000-4000-8000-000000000201/publishing-requirements",
  },
  {
    method: "GET",
    operationId: "startPlatformOAuth",
    path: "/api/v1/platforms/threads/connect",
  },
  {
    method: "GET",
    operationId: "completePlatformOAuth",
    path: "/api/v1/platforms/threads/callback?code=provider-code&state=ABCDEFGHIJKLMNOPQRSTUV.statenonce1234567890",
  },
  {
    method: "DELETE",
    operationId: "disconnectPlatformAccount",
    path: "/api/v1/platforms/00000000-0000-4000-8000-000000000201",
  },
  {
    method: "GET",
    operationId: "getOAuthSelection",
    path: "/api/v1/oauth-selections/select_session_alpha_1234567890",
  },
  {
    method: "POST",
    operationId: "confirmOAuthSelection",
    path: "/api/v1/oauth-selections/select_session_alpha_1234567890/confirm",
  },
  {
    method: "DELETE",
    operationId: "cancelOAuthSelection",
    path: "/api/v1/oauth-selections/select_session_alpha_1234567890",
  },
  { method: "GET", operationId: "listPosts", path: "/api/v1/posts" },
  {
    method: "GET",
    operationId: "getPublishingPreferences",
    path: "/api/v1/publishing-preferences",
  },
  {
    method: "PUT",
    operationId: "updatePublishingPreferences",
    path: "/api/v1/publishing-preferences",
  },
  { method: "POST", operationId: "createPost", path: "/api/v1/posts" },
  {
    method: "GET",
    operationId: "getPost",
    path: "/api/v1/posts/00000000-0000-4000-8000-000000000701",
  },
  {
    method: "PATCH",
    operationId: "updatePost",
    path: "/api/v1/posts/00000000-0000-4000-8000-000000000701",
  },
  {
    method: "DELETE",
    operationId: "deletePost",
    path: "/api/v1/posts/00000000-0000-4000-8000-000000000701",
  },
  {
    method: "POST",
    operationId: "schedulePost",
    path: "/api/v1/posts/00000000-0000-4000-8000-000000000701/schedule",
  },
  {
    method: "POST",
    operationId: "createUploadSession",
    path: "/api/v1/asset-upload-sessions",
  },
  {
    method: "GET",
    operationId: "getUploadSession",
    path: "/api/v1/asset-upload-sessions/00000000-0000-4000-8000-000000000501",
  },
  {
    method: "DELETE",
    operationId: "abortUploadSession",
    path: "/api/v1/asset-upload-sessions/00000000-0000-4000-8000-000000000501",
  },
  {
    method: "POST",
    operationId: "createUploadPartUrls",
    path: "/api/v1/asset-upload-sessions/00000000-0000-4000-8000-000000000501/parts",
  },
  {
    method: "POST",
    operationId: "completeUploadSession",
    path: "/api/v1/asset-upload-sessions/00000000-0000-4000-8000-000000000501/complete",
  },
  {
    method: "GET",
    operationId: "getAsset",
    path: "/api/v1/assets/00000000-0000-4000-8000-000000000101",
  },
  {
    method: "GET",
    operationId: "getAssetDownloadUrl",
    path: "/api/v1/assets/00000000-0000-4000-8000-000000000101/download-url",
  },
  {
    method: "GET",
    operationId: "getAssetPreviewUrl",
    path: "/api/v1/assets/00000000-0000-4000-8000-000000000101/preview-url",
  },
  {
    method: "GET",
    operationId: "listDistributions",
    path: "/api/v1/distributions",
  },
  {
    method: "GET",
    operationId: "getDistribution",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301",
  },
  {
    method: "GET",
    operationId: "getBroadcast",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301/broadcast",
  },
  {
    method: "POST",
    operationId: "endBroadcast",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301/broadcast/end",
  },
  {
    method: "PATCH",
    operationId: "updateScheduledDistribution",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301",
  },
  {
    method: "DELETE",
    operationId: "cancelDistribution",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301",
  },
  {
    method: "POST",
    operationId: "retryDistribution",
    path: "/api/v1/distributions/00000000-0000-4000-8000-000000000301/retry",
  },
  {
    method: "GET",
    operationId: "listCalendarEvents",
    path: "/api/v1/calendar?start=2026-01-01T00%3A00%3A00Z&end=2026-01-31T00%3A00%3A00Z",
  },
  {
    method: "GET",
    operationId: "getAnalyticsSummary",
    path: "/api/v1/analytics?start=2026-01-01T00%3A00%3A00Z&end=2026-01-31T00%3A00%3A00Z",
  },
  {
    method: "GET",
    operationId: "getAnalyticsDashboard",
    path: "/api/v1/analytics/dashboard?start=2026-01-01T00%3A00%3A00Z&end=2026-01-31T00%3A00%3A00Z",
  },
  {
    method: "GET",
    operationId: "getAnalyticsPosts",
    path: "/api/v1/analytics/posts?start=2026-01-01T00%3A00%3A00Z&end=2026-01-31T00%3A00%3A00Z",
  },
  {
    method: "GET",
    operationId: "getDistributionAnalytics",
    path: "/api/v1/analytics/00000000-0000-4000-8000-000000000301",
  },
  { method: "GET", operationId: "listInboxComments", path: "/api/v1/inbox" },
  {
    method: "POST",
    operationId: "replyToComment",
    path: "/api/v1/inbox/00000000-0000-4000-8000-000000000401/reply",
  },
  {
    method: "GET",
    operationId: "listQueues",
    path: "/api/v1/queues?brand_profile_id=00000000-0000-4000-8000-000000000111",
  },
  { method: "POST", operationId: "createQueue", path: "/api/v1/queues" },
  {
    method: "GET",
    operationId: "getQueue",
    path: "/api/v1/queues/00000000-0000-4000-8000-000000000801",
  },
  {
    method: "PATCH",
    operationId: "updateQueue",
    path: "/api/v1/queues/00000000-0000-4000-8000-000000000801",
  },
  {
    method: "DELETE",
    operationId: "deleteQueue",
    path: "/api/v1/queues/00000000-0000-4000-8000-000000000801",
  },
  {
    method: "DELETE",
    operationId: "removePostFromQueue",
    path: "/api/v1/queues/00000000-0000-4000-8000-000000000801/posts/00000000-0000-4000-8000-000000000701",
  },
  { method: "GET", operationId: "getReportingPolicy", path: "/api/v1/installation/reporting" },
  {
    method: "PUT",
    operationId: "updateReportingPreferences",
    path: "/api/v1/installation/reporting",
  },
  {
    method: "GET",
    operationId: "getReportingFeedback",
    path: "/api/v1/installation/reporting/feedback",
  },
  {
    method: "POST",
    operationId: "submitReportingFeedback",
    path: "/api/v1/installation/reporting/feedback",
  },
  {
    method: "POST",
    operationId: "ingestDiagnosticReport",
    path: "/api/v1/installation/reporting/diagnostics",
  },
];

function body<T>(operationId: string): T {
  return catalog.operations[operationId]!.success.body as T;
}

const coreService = {
  analyticsPosts: () => Effect.succeed(body("getAnalyticsPosts")),
  dashboardAnalytics: () => Effect.succeed(body("getAnalyticsDashboard")),
  calendar: () => Effect.succeed(body<{ events: unknown[] }>("listCalendarEvents").events),
  cancelDistribution: () =>
    Effect.succeed({
      replayed: false,
      status: 204 as const,
      value: body("getDistribution"),
    }),
  disconnectPlatform: () => Effect.succeed({ replayed: false, value: undefined }),
  distributionAnalytics: () =>
    Effect.succeed(body<{ snapshots: unknown[] }>("getDistributionAnalytics").snapshots),
  getDistribution: () => Effect.succeed(body("getDistribution")),
  inbox: () => Effect.succeed(body("listInboxComments")),
  listDistributions: () => Effect.succeed(body("listDistributions")),
  listPlatformAccounts: () =>
    Effect.succeed(body<{ accounts: unknown[] }>("listPlatformAccounts").accounts),
  platformCapabilities: () =>
    body<{ capabilities: unknown[] }>("listPlatformCapabilities").capabilities,
  replyToComment: () =>
    Effect.succeed({
      replayed: false,
      value: body("replyToComment"),
    }),
  retryDistribution: () =>
    Effect.succeed({
      replayed: false,
      value: body("retryDistribution"),
    }),
  summaryAnalytics: () => Effect.succeed(body("getAnalyticsSummary")),
  updateDistribution: () =>
    Effect.succeed({
      replayed: false,
      value: body("updateScheduledDistribution"),
    }),
} as CoreApiService;

const assetService = {
  abortUploadSession: () => Effect.succeed({ replayed: false }),
  completeUploadSession: () =>
    Effect.succeed({
      replayed: false,
      value: body("completeUploadSession"),
    }),
  createUploadPartUrls: () => Effect.succeed(body("createUploadPartUrls")),
  createUploadSession: () =>
    Effect.succeed({
      replayed: false,
      value: body("createUploadSession"),
    }),
  getAsset: () => Effect.succeed(body("getAsset")),
  getAssetDownloadUrl: () => Effect.succeed(body("getAssetDownloadUrl")),
  getAssetPreviewUrl: () => Effect.succeed(body("getAssetPreviewUrl")),
  getUploadSession: () => Effect.succeed(body("getUploadSession")),
} as AssetApiService;

const postService = {
  createPost: () =>
    Effect.succeed({
      replayed: false,
      value: body("createPost"),
    }),
  deletePost: () =>
    Effect.succeed({
      replayed: false,
      value: body("deletePost"),
    }),
  getPost: () => Effect.succeed(body("getPost")),
  listPosts: () => Effect.succeed(body("listPosts")),
  schedulePost: () =>
    Effect.succeed({
      replayed: false,
      value: body("schedulePost"),
    }),
  updatePost: () =>
    Effect.succeed({
      replayed: false,
      value: body("updatePost"),
    }),
} as PostApiService;

const publishingQueueService: PublishingQueueApiService = {
  list: () => Effect.succeed(body<components["schemas"]["QueueListResponse"]>("listQueues")),
  get: () => Effect.succeed(body<components["schemas"]["PublishingQueue"]>("getQueue")),
  createQueue: () =>
    Effect.succeed({
      replayed: false,
      value: body<components["schemas"]["PublishingQueue"]>("createQueue"),
    }),
  updateQueue: () =>
    Effect.succeed({
      replayed: false,
      value: body<components["schemas"]["PublishingQueue"]>("updateQueue"),
    }),
  deleteQueue: () => Effect.succeed({ replayed: false, value: null }),
  removePost: () =>
    Effect.succeed({
      replayed: false,
      value: body<components["schemas"]["Post"]>("removePostFromQueue"),
    }),
};

const publishingPreferencesService: PublishingPreferencesApiService = {
  get: () => Effect.succeed(body("getPublishingPreferences")),
  replace: () =>
    Effect.succeed({
      replayed: false,
      value: body("updatePublishingPreferences"),
    }),
};

const brandProfileService = {
  createBrandProfile: () =>
    Effect.succeed({
      replayed: false,
      value: body("createBrandProfile"),
    }),
  deleteBrandProfile: () =>
    Effect.succeed({
      replayed: false,
      value: body("deleteBrandProfile"),
    }),
  getBrandProfile: () => Effect.succeed(body("getBrandProfile")),
  listBrandProfiles: () =>
    Effect.succeed(body<{ profiles: unknown[] }>("listBrandProfiles").profiles),
  listDeletedBrandProfiles: () =>
    Effect.succeed(body<{ profiles: unknown[] }>("listDeletedBrandProfiles").profiles),
  restoreBrandProfile: () =>
    Effect.succeed({
      replayed: false,
      value: body("restoreBrandProfile"),
    }),
  updateBrandProfile: () =>
    Effect.succeed({
      replayed: false,
      value: body("updateBrandProfile"),
    }),
} as BrandProfileApiService;

const capabilities = body<{
  capabilities: CoreApiService["platformCapabilities"] extends () => infer T ? T : never;
}>("listPlatformCapabilities").capabilities;
const threadsCapability = capabilities.find((capability) => capability.platform === "threads")!;
const providerRegistry = new ProviderRegistry();
providerRegistry.register("threads", {
  authorizationUrl: () => "https://provider.example.test/oauth/authorize",
  capability: {
    ...threadsCapability,
    accepted_mime_types: [],
    analytics: false,
    asset_types: [],
    comments: false,
    publish: false,
    reply: false,
  },
  exchangeAuthorizationCode: async () => ({
    accessToken: "provider-access-token",
    account: { displayName: "Creator", id: "provider-account" },
    refreshToken: "provider-refresh-token",
    scopes: ["threads_basic", "threads_content_publish"],
  }),
  transferModes: [],
});
providerRegistry.register("youtube", {
  capability: {
    ...capabilities.find((capability) => capability.platform === "youtube")!,
    connect_available: false,
    analytics: false,
    comments: false,
    publish: false,
    reply: false,
  },
  getBroadcastInfo: async () => ({
    state: "ready",
    ingestUrl: "rtmps://example.invalid/live",
    streamKey: "preview-only-not-a-real-stream-key",
  }),
  endBroadcast: async () => ({
    outcome: "confirmed_success",
    providerOperationId: "live:contract-broadcast",
  }),
  transferModes: [],
});

const conformanceTestKey = "0123456789abcdef0123456789abcdef";
const oauthState = {
  create: async () => undefined,
  consume: async () => ({
    expires_at: Date.now() + 60_000,
    organization_id: "00000000-0000-4000-8000-000000000001",
    pkce_verifier: "pkce-verifier",
    provider: "threads",
    redirect_path: "/channels",
    user_id: "00000000-0000-4000-8000-000000000012",
  }),
  appendSelectionCandidates: async () => undefined,
  createSelection: async () => undefined,
  finalizeSelection: async () => undefined,
  getSelection: async () => {
    if (contractFailureStatus === 404) return null;
    return body<components["schemas"]["OAuthSelection"]>("getOAuthSelection");
  },
  claimSelection: async () => {
    if (contractFailureStatus === 404) return { status: "not_found" as const };
    if (contractFailureStatus === 400)
      return { status: "invalid_account" as const, message: "Invalid account" };
    const cipher = new TokenCipher(conformanceTestKey);
    const sealed = await cipher.encrypt(
      JSON.stringify({
        accessToken: "provider-access-token",
        account: { id: "page_1001", displayName: "Acme Main Facebook Page" },
        scopes: [],
      }),
    );
    return {
      claimToken: "test-claim-token",
      encryptedConnection: sealed,
      organizationId: "00000000-0000-4000-8000-000000000001",
      platform: "facebook",
      status: "claimed" as const,
      userId: "00000000-0000-4000-8000-000000000012",
    };
  },
  completeSelection: async () => true,
  releaseSelectionClaim: async () => true,
  cancelSelection: async () => {
    if (contractFailureStatus === 404) return { status: "not_found" as const };
    return { status: "cancelled" as const };
  },
};
const env = fakeEnv({
  ALLOWED_ORIGINS: "http://localhost:3000",
  ASSETS: fakeR2Bucket({}),
  DB_AUTHENTICATED: {} as Hyperdrive,
  DB_SYSTEM: {} as Hyperdrive,
  APP_URL: "http://localhost:3000",
  OPERATOR_HOSTNAME: "localhost",
  OAUTH_STATE: fakeOAuthStateNamespace(oauthState),
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_ACCOUNT_ID: "test-account",
  R2_BUCKET_NAME: "test-assets",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  TOKEN_ENCRYPTION_KEY: conformanceTestKey,
  VERSION: "1.0.0-target.0",
});

const actorFixture = {
  authUserId: "ba_user_alpha_01",
  claims: {
    organizationId: "00000000-0000-4000-8000-000000000001",
    organizationRole: "admin",
    subject: "ba_user_alpha_01",
    userId: "00000000-0000-4000-8000-000000000012",
  },
  role: "admin" as const,
  displayName: "Alpha Admin",
  email: "alpha-admin@example.test",
  isInstallationOwner: true,
  userId: "00000000-0000-4000-8000-000000000012",
  workspace: {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Alpha",
    slug: "org-alpha",
  },
};

const jwtIdentity: JwtIdentity = {
  email: "alpha@example.com",
  name: "Alpha User",
  subject: "ba_user_alpha_01",
};

const bearerAuthorization = "Bearer test-only.jwt";

let contractFailureStatus: number | undefined;

function authOperationId(request: Request): string {
  const operationByPath = new Map(
    Object.entries({
      "/api/auth/setup-status": "getSetupStatus",
      "/api/auth/send-verification-email": "resendVerification",
      "/api/auth/two-factor/enable": "enableTwoFactor",
      "/api/auth/two-factor/disable": "disableTwoFactor",
      "/api/auth/two-factor/generate-backup-codes": "generateBackupCodes",
      "/api/auth/two-factor/verify-totp": "verifyTotp",
      "/api/auth/two-factor/verify-backup-code": "verifyBackupCode",
      "/api/auth/change-password": "changePassword",
      "/api/auth/get-session": "getAuthSession",
      "/api/auth/request-password-reset": "requestPasswordReset",
      "/api/auth/reset-password": "resetPassword",
      "/api/auth/sign-in/email": "signInWithEmail",
      "/api/auth/sign-out": "signOut",
      "/api/auth/sign-up/email": "signUpWithEmail",
      "/api/auth/verify-email": "verifyEmail",
    }),
  );
  const operation = operationByPath.get(new URL(request.url).pathname);
  if (operation === undefined) {
    throw new Error(`Unexpected Better Auth route: ${request.url}`);
  }
  return operation;
}

function authContractResponse(operationId: string): Response {
  const operation = catalog.operations[operationId]!;
  const response =
    contractFailureStatus === undefined
      ? operation.success
      : operation.errors.find((candidate) => candidate.status === contractFailureStatus);
  if (response === undefined) {
    throw new Error(`No ${contractFailureStatus} fixture exists for ${operationId}.`);
  }
  return new Response(response.body === undefined ? null : JSON.stringify(response.body), {
    headers: {
      ...(response.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...response.headers,
    },
    status: response.status,
  });
}

const betterAuthStub = {
  getSession: async () => null,
  handler: async (request: Request) => authContractResponse(authOperationId(request)),
};

function workspaceContractResponse(operationId: string): Response {
  const operation = catalog.operations[operationId]!;
  const response =
    contractFailureStatus === undefined
      ? operation.success
      : operation.errors.find((candidate) => candidate.status === contractFailureStatus);
  if (response === undefined) {
    throw new Error(`No ${contractFailureStatus} fixture exists for ${operationId}.`);
  }
  return new Response(response.body === undefined ? null : JSON.stringify(response.body), {
    headers: {
      ...(response.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...response.headers,
    },
    status: response.status,
  });
}

function registerWorkspaceContractRoutes(lifecycleApp: Hono<ApiWorkerEnvironment>): void {
  lifecycleApp.get("/api/v1/workspaces", () => workspaceContractResponse("listMyWorkspaces"));
  lifecycleApp.get("/operator/v1/users/search", () =>
    workspaceContractResponse("searchOperatorUsers"),
  );
  lifecycleApp.get("/operator/v1/audit", () =>
    workspaceContractResponse("listOperatorAuditEntries"),
  );
  lifecycleApp.get("/api/v1/impersonation", () =>
    workspaceContractResponse("getImpersonationStatus"),
  );
  lifecycleApp.post("/api/v1/impersonation/end", () =>
    workspaceContractResponse("endImpersonation"),
  );
  lifecycleApp.post("/operator/v1/users/:userId/impersonate", () =>
    workspaceContractResponse("impersonateOperatorUser"),
  );
  lifecycleApp.get("/operator/v1/users/:userId", () =>
    workspaceContractResponse("inspectOperatorUser"),
  );
  lifecycleApp.get("/operator/v1/workspaces/search", () =>
    workspaceContractResponse("searchOperatorWorkspaces"),
  );
  lifecycleApp.get("/operator/v1/workspaces/:workspaceId", () =>
    workspaceContractResponse("inspectOperatorWorkspace"),
  );
  lifecycleApp.post("/operator/v1/users/:userId/ban", () =>
    workspaceContractResponse("banOperatorUser"),
  );
  lifecycleApp.post("/operator/v1/users/:userId/unban", () =>
    workspaceContractResponse("unbanOperatorUser"),
  );
  lifecycleApp.post("/operator/v1/workspaces/:workspaceId/suspend", () =>
    workspaceContractResponse("suspendOperatorWorkspace"),
  );
  lifecycleApp.post("/operator/v1/workspaces/:workspaceId/unsuspend", () =>
    workspaceContractResponse("unsuspendOperatorWorkspace"),
  );
  lifecycleApp.post("/operator/v1/workspaces/:workspaceId/publishing-freeze", () =>
    workspaceContractResponse("setOperatorPublishingFrozen"),
  );
  lifecycleApp.post("/operator/v1/workspaces/:workspaceId/overrides", () =>
    workspaceContractResponse("setOperatorWorkspaceOverrides"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/members", () =>
    workspaceContractResponse("listWorkspaceMembers"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/invitations", () =>
    workspaceContractResponse("listWorkspaceInvitations"),
  );
  lifecycleApp.patch("/api/v1/workspaces/:workspaceId", () =>
    workspaceContractResponse("updateWorkspace"),
  );
  lifecycleApp.post("/api/v1/workspaces/:workspaceId/invitations", () =>
    workspaceContractResponse("createWorkspaceInvitation"),
  );
  lifecycleApp.post("/api/v1/workspaces/:workspaceId/invitations/:invitationId/resend", () =>
    workspaceContractResponse("resendWorkspaceInvitation"),
  );
  lifecycleApp.delete("/api/v1/workspaces/:workspaceId/invitations/:invitationId", () =>
    workspaceContractResponse("revokeWorkspaceInvitation"),
  );
  lifecycleApp.get("/api/v1/workspace-invitations/:token", () =>
    workspaceContractResponse("getWorkspaceInvitation"),
  );
  lifecycleApp.post("/api/v1/workspace-invitations/:token/accept", () =>
    workspaceContractResponse("acceptWorkspaceInvitation"),
  );
  lifecycleApp.patch("/api/v1/workspaces/:workspaceId/members/:memberId", () =>
    workspaceContractResponse("updateWorkspaceMember"),
  );
  lifecycleApp.delete("/api/v1/workspaces/:workspaceId/members/:memberId", () =>
    workspaceContractResponse("removeWorkspaceMember"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/audit", () =>
    workspaceContractResponse("listWorkspaceAudit"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/entitlements", () =>
    workspaceContractResponse("getWorkspaceEntitlements"),
  );
  lifecycleApp.post("/api/v1/workspaces/:workspaceId/billing/checkout", () =>
    workspaceContractResponse("createBillingCheckout"),
  );
  lifecycleApp.post("/api/v1/workspaces/:workspaceId/billing/portal", () =>
    workspaceContractResponse("createBillingCustomerPortal"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/export", () =>
    workspaceContractResponse("exportWorkspaceData"),
  );
  lifecycleApp.post("/api/v1/workspaces/:workspaceId/deletion", () =>
    workspaceContractResponse("deleteWorkspace"),
  );
  lifecycleApp.get("/api/v1/workspaces/:workspaceId/deletion", () =>
    workspaceContractResponse("getWorkspaceDeletion"),
  );
  lifecycleApp.post("/api/v1/users/me/deletion", () =>
    workspaceContractResponse("deleteCurrentAccount"),
  );
  lifecycleApp.get("/api/v1/users/me/deletion", () =>
    workspaceContractResponse("getCurrentAccountDeletion"),
  );
}

function registerInstallationContractRoutes(installationApp: Hono<ApiWorkerEnvironment>): void {
  installationApp.get("/api/v1/installation", () => workspaceContractResponse("getInstallation"));
  installationApp.post("/api/v1/installation/members/:memberId/suspend", () =>
    workspaceContractResponse("suspendInstallationMember"),
  );
  installationApp.post("/api/v1/installation/members/:memberId/reactivate", () =>
    workspaceContractResponse("reactivateInstallationMember"),
  );
  installationApp.delete("/api/v1/installation/members/:memberId", () =>
    workspaceContractResponse("deleteInstallationMember"),
  );
  installationApp.post("/api/v1/installation/ownership-transfer", () =>
    workspaceContractResponse("transferInstallationOwnership"),
  );
}

function registerReportingContractRoutes(reportingApp: Hono<ApiWorkerEnvironment>): void {
  reportingApp.get("/api/v1/installation/reporting", () =>
    workspaceContractResponse("getReportingPolicy"),
  );
  reportingApp.put("/api/v1/installation/reporting", () =>
    workspaceContractResponse("updateReportingPreferences"),
  );
  reportingApp.get("/api/v1/installation/reporting/feedback", () =>
    workspaceContractResponse("getReportingFeedback"),
  );
  reportingApp.post("/api/v1/installation/reporting/feedback", () =>
    workspaceContractResponse("submitReportingFeedback"),
  );
  reportingApp.post("/api/v1/installation/reporting/diagnostics", () =>
    workspaceContractResponse("ingestDiagnosticReport"),
  );
}

function registerOnboardingContractRoutes(onboardingApp: Hono<ApiWorkerEnvironment>): void {
  onboardingApp.get("/api/v1/onboarding", () => workspaceContractResponse("getOnboarding"));
  onboardingApp.patch("/api/v1/onboarding", () => workspaceContractResponse("saveOnboarding"));
  onboardingApp.post("/api/v1/onboarding/complete", () =>
    workspaceContractResponse("completeOnboarding"),
  );
}

registerWorkspaceLifecycleRoutes.mockImplementation(registerWorkspaceContractRoutes);
registerInstallationRoutes.mockImplementation(registerInstallationContractRoutes);
registerOnboardingRoutes.mockImplementation(registerOnboardingContractRoutes);
registerReportingRoutes.mockImplementation(registerReportingContractRoutes);

const app = createApiApp({
  assetService,
  betterAuth: () => betterAuthStub,
  brandProfileService,
  coreService,
  loadCurrentUser: async () => body("getCurrentUser"),
  providerRegistry,
  publicationRequirements: () =>
    Effect.succeed({
      commentAllowed: true,
      creatorAvatarUrl: "https://cdn.example.test/tiktok-alpha.jpg",
      creatorDisplayName: "Alpha on TikTok",
      creatorUsername: "alpha.creator",
      duetAllowed: false,
      maxVideoDurationSeconds: 300,
      platform: "tiktok" as const,
      privacyLevels: ["PUBLIC_TO_EVERYONE" as const, "SELF_ONLY" as const],
      stitchAllowed: true,
    }),
  postService,
  publishingPreferencesService,
  publishingQueueService,
  resolveActor: async () => actorFixture,
  revokeOAuthConnection: () => Effect.succeed(undefined),
  saveOAuthConnection: () => Effect.succeed(undefined),
  verifyAccessToken: async () => ({
    email: "operator@example.test",
    subject: "conformance-operator",
  }),
  verifyJwtToken: async () => jwtIdentity,
});

const unsupportedCapabilities = capabilities.map((capability) => ({
  ...capability,
  connect_available: false,
}));

function errorApp(status: number) {
  contractFailureStatus = status;
  const code =
    status === 401
      ? "authentication_required"
      : status === 404
        ? "not_found"
        : status === 409
          ? "invalid_state"
          : status === 422
            ? "validation_error"
            : "invalid_request";
  const effectFailure = () =>
    Effect.fail(new CoreApiError(status, code, "The contract error fixture was requested."));
  const throwingCore = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === "then") return undefined;
        return property === "platformCapabilities" ? () => unsupportedCapabilities : effectFailure;
      },
    },
  ) as CoreApiService;
  const throwingAssets = new Proxy(
    {},
    {
      get: (_target, property) => (property === "then" ? undefined : effectFailure),
    },
  ) as AssetApiService;
  const throwingPosts = new Proxy(
    {},
    {
      get: (_target, property) => (property === "then" ? undefined : effectFailure),
    },
  ) as PostApiService;
  const throwingBrandProfiles = new Proxy(
    {},
    {
      get: (_target, property) => (property === "then" ? undefined : effectFailure),
    },
  ) as BrandProfileApiService;

  return createApiApp({
    assetService: throwingAssets,
    betterAuth: () => betterAuthStub,
    brandProfileService: throwingBrandProfiles,
    coreService: throwingCore,
    loadCurrentUser: async () => body("getCurrentUser"),
    providerRegistry: new ProviderRegistry(),
    publicationRequirements: effectFailure,
    postService: throwingPosts,
    publishingPreferencesService: {
      get: effectFailure,
      replace: effectFailure,
    },
    publishingQueueService: {
      list: effectFailure,
      get: effectFailure,
      createQueue: effectFailure,
      updateQueue: effectFailure,
      deleteQueue: effectFailure,
      removePost: effectFailure,
    },
    resolveActor: async () => actorFixture,
    revokeOAuthConnection: () => Effect.succeed(undefined),
    saveOAuthConnection: () => Effect.succeed(undefined),
    verifyAccessToken: async () => ({
      email: "operator@example.test",
      subject: "conformance-operator",
    }),
    verifyJwtToken: async () => jwtIdentity,
  });
}

const errorPathOverrides = new Map(
  Object.entries({
    getAnalyticsSummary:
      "/api/v1/analytics?start=2026-02-01T00%3A00%3A00Z&end=2026-01-01T00%3A00%3A00Z",
    getAnalyticsPosts:
      "/api/v1/analytics/posts?start=2026-02-01T00%3A00%3A00Z&end=2026-01-01T00%3A00%3A00Z",
    getReadiness: "/api/v1/ready",
    listCalendarEvents:
      "/api/v1/calendar?start=2026-02-01T00%3A00%3A00Z&end=2026-01-01T00%3A00%3A00Z",
    startPlatformOAuth: "/api/v1/platforms/tiktok/connect",
  }),
);

const volatileSuccessBodies = new Set(["getHealth", "getReadiness"]);

function locationView(operationId: string, location: string) {
  const url = new URL(location);
  if (operationId !== "completePlatformOAuth") {
    return { origin: url.origin, pathname: url.pathname };
  }
  const params = new URLSearchParams(url.search);
  const ticket = params.get("selection_id");
  params.delete("selection_id");
  return { origin: url.origin, pathname: url.pathname, query: params.toString(), ticket };
}

function expectedLocationView(testCase: ConformanceCase, location: string) {
  const url = new URL(location);
  if (testCase.operationId !== "completePlatformOAuth") {
    return { origin: url.origin, pathname: url.pathname };
  }
  const params = new URLSearchParams(url.search);
  params.delete("selection_id");
  const platform = new URL(testCase.path, url.origin).pathname.split("/")[4];
  if (!platform) throw new Error("The callback fixture must name a Platform");
  params.set("provider", platform);
  return {
    origin: url.origin,
    pathname: "/channels/connect",
    query: params.toString(),
    ticket: expect.stringMatching(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/),
  };
}

describe("API Worker OpenAPI conformance", () => {
  beforeEach(async () => {
    contractFailureStatus = undefined;
    const accessToken = await new TokenCipher(conformanceTestKey).encrypt(
      "test-only-provider-token",
    );
    const query = vi
      .fn<EffectTransactionClient["query"]>()
      .mockImplementationOnce(() => {
        const rows =
          contractFailureStatus === 404
            ? []
            : [
                {
                  org_id: actorFixture.workspace.id,
                  platform: "youtube",
                  platform_user_id: "contract-channel",
                  provider_operation_id: "live:contract-broadcast",
                  access_token: accessToken,
                  token_expires_at: null,
                  revoked_at: null,
                  connection_status: contractFailureStatus === 409 ? "disconnected" : "connected",
                  role: contractFailureStatus === 403 ? "viewer" : "admin",
                },
              ];
        return Effect.succeed({
          rows,
          rowCount: rows.length,
          command: "SELECT",
          fields: [],
          oid: 0,
        });
      })
      .mockReturnValueOnce(
        Effect.succeed({
          rows: [{ idempotency_key: "broadcast-end" }],
          rowCount: 1,
          command: "INSERT",
          fields: [],
          oid: 0,
        }),
      )
      .mockReturnValue(
        Effect.succeed({ rows: [], rowCount: 0, command: "UPDATE", fields: [], oid: 0 }),
      );
    withTenantTransactionEffect.mockImplementation(
      <A, E>(
        _session: typeof actorFixture.claims,
        operation: (client: { query: typeof query }) => Effect.Effect<A, E>,
      ) => operation({ query }),
    );
  });
  let validator: ContractValidator;

  beforeAll(async () => {
    validator = await ContractValidator.create();
  });

  for (const testCase of cases) {
    it(`${testCase.method} ${testCase.path} implements ${testCase.operationId}`, async () => {
      const example = catalog.operations[testCase.operationId]!;
      const requestId = `conformance-${testCase.operationId}`;
      const headers = {
        Authorization: bearerAuthorization,
        ...(testCase.path.startsWith("/operator/")
          ? { "Cf-Access-Jwt-Assertion": "conformance-access-token" }
          : {}),
        "Idempotency-Key": `worker-conformance-${testCase.operationId}`,
        "X-Request-ID": requestId,
        ...(example.request === undefined ? {} : { "Content-Type": "application/json" }),
      };
      const requestBody =
        example.request === undefined ? undefined : JSON.stringify(example.request);

      const response = await app.request(
        testCase.path,
        { body: requestBody, headers, method: testCase.method },
        env,
      );
      expect(response.status, testCase.operationId).toBe(example.success.status);
      expect(response.headers.get("X-Request-ID"), testCase.operationId).toBe(requestId);

      const responseBody = response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : undefined;
      expect(
        validator.validateResponse(testCase.operationId, response.status, responseBody),
        testCase.operationId,
      ).toBeUndefined();

      expect(responseBody, `${testCase.operationId} golden response`).toEqual(
        volatileSuccessBodies.has(testCase.operationId) ? expect.any(Object) : example.success.body,
      );
      const successHeaders = Object.entries(example.success.headers ?? {});
      for (const [headerName] of successHeaders) {
        expect(
          response.headers.get(headerName),
          `${testCase.operationId} ${headerName}`,
        ).toBeTruthy();
      }
      const location = successHeaders.find(([name]) => name.toLowerCase() === "location");
      expect(
        location && locationView(testCase.operationId, response.headers.get(location[0]) ?? ""),
        `${testCase.operationId} Location`,
      ).toEqual(location && expectedLocationView(testCase, location[1]));
    });
  }

  it("covers every OpenAPI operation and every golden success fixture", () => {
    const operationIds = cases.map((item) => item.operationId).sort();
    expect(operationIds).toEqual([...validator.operations.keys()].sort());
    expect(operationIds).toEqual(Object.keys(catalog.operations).sort());
  });

  for (const testCase of cases) {
    const example = catalog.operations[testCase.operationId]!;
    for (const [errorIndex, errorExample] of example.errors.entries()) {
      it(`${testCase.operationId} implements its documented ${errorExample.status} error fixture`, async () => {
        const errorRequest = errorPathOverrides.get(testCase.operationId) ?? testCase.path;
        const headers = {
          ...(testCase.path.startsWith("/operator/")
            ? { "Cf-Access-Jwt-Assertion": "conformance-access-token" }
            : {}),
          "Idempotency-Key": `worker-error-${testCase.operationId}-${errorIndex}`,
          ...(errorExample.status === 401 ? {} : { Authorization: bearerAuthorization }),
          ...(example.request === undefined ? {} : { "Content-Type": "application/json" }),
        };
        const requestBody =
          example.request === undefined ? undefined : JSON.stringify(example.request);

        const errorEnvironment =
          testCase.operationId === "getReadiness"
            ? fakeEnv({ ...env, DB_SYSTEM: undefined })
            : testCase.operationId === "completePlatformOAuth"
              ? fakeEnv({ ...env, APP_URL: undefined })
              : env;
        const response = await errorApp(errorExample.status).request(
          errorRequest,
          { body: requestBody, headers, method: testCase.method },
          errorEnvironment,
        );
        expect(response.status, testCase.operationId).toBe(errorExample.status);
        const responseBody = response.headers.get("content-type")?.includes("application/json")
          ? await response.json()
          : undefined;
        expect(
          validator.validateResponse(testCase.operationId, response.status, responseBody),
          `${testCase.operationId} ${errorExample.status}`,
        ).toBeUndefined();
      });
    }
  }
});

describe("runtime contract cases", () => {
  beforeEach(() => {
    contractFailureStatus = undefined;
  });

  it("loads a versioned shared manifest", () => {
    expect(parityManifest.version).toBe(1);
    expect(parityManifest.cases.length).toBeGreaterThan(0);
  });

  for (const parity of parityManifest.cases) {
    it(`${parity.method} ${parity.path} preserves ${parity.name}`, async () => {
      const response = await app.request(parity.path, { method: parity.method }, env);
      expect(response.status).toBe(parity.expected_status);
      expect(response.headers.get("content-type")).toContain(parity.expected_content_type);
    });
    const jsonSubset = parity.json_subset;
    if (jsonSubset) {
      it(`${parity.method} ${parity.path} preserves the ${parity.name} body`, async () => {
        const response = await app.request(parity.path, { method: parity.method }, env);
        await expect(response.json()).resolves.toMatchObject(jsonSubset);
      });
    }
  }
});
