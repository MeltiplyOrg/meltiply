import type { components } from "@meltiply/contracts/schema";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { ApiClientService, type ApiClientServiceShape } from "./api-client";
import { runQueryEffect } from "./runtime";

const profile: components["schemas"]["UserProfile"] = {
  active_organization: { id: "org_alpha", name: "Alpha Corp", role: "admin", slug: "alpha-corp" },
  avatar_url: null,
  created_at: "2026-09-12T12:00:00.000Z",
  display_name: "Ada Lovelace",
  is_installation_owner: false,
  email: "ada@example.com",
  id: "user_ada",
  updated_at: "2026-09-12T12:00:00.000Z",
};

function pendingUntilAborted(finalized: string[]) {
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.sync(() => finalized.push("finalized")));
    return yield* Effect.never;
  });
}

class ExpectedTestFailure extends Error {
  readonly _tag = "ExpectedTestFailure";
}

function unstubbed(name: string) {
  return () => Effect.die(new Error(`ApiClientService.${name} is not stubbed in this test`));
}

const unstubbedShape: ApiClientServiceShape = {
  abortUploadSession: unstubbed("abortUploadSession"),
  acceptWorkspaceInvitation: unstubbed("acceptWorkspaceInvitation"),
  cancelDistribution: unstubbed("cancelDistribution"),
  cancelOAuthSelection: unstubbed("cancelOAuthSelection"),
  completeOnboarding: unstubbed("completeOnboarding"),
  completeUploadSession: unstubbed("completeUploadSession"),
  confirmOAuthSelection: unstubbed("confirmOAuthSelection"),
  createBrandProfile: unstubbed("createBrandProfile"),
  createPost: unstubbed("createPost"),
  createQueue: unstubbed("createQueue"),
  createUploadPartUrls: unstubbed("createUploadPartUrls"),
  createUploadSession: unstubbed("createUploadSession"),
  createBillingCheckout: unstubbed("createBillingCheckout"),
  createBillingCustomerPortal: unstubbed("createBillingCustomerPortal"),
  createWorkspaceInvitation: unstubbed("createWorkspaceInvitation"),
  deleteCurrentAccount: unstubbed("deleteCurrentAccount"),
  deleteWorkspace: unstubbed("deleteWorkspace"),
  exportWorkspaceData: unstubbed("exportWorkspaceData"),
  getCurrentAccountDeletion: unstubbed("getCurrentAccountDeletion"),
  getWorkspaceDeletion: unstubbed("getWorkspaceDeletion"),
  deleteBrandProfile: unstubbed("deleteBrandProfile"),
  deleteInstallationMember: unstubbed("deleteInstallationMember"),
  deletePost: unstubbed("deletePost"),
  deleteQueue: unstubbed("deleteQueue"),
  disconnectPlatform: unstubbed("disconnectPlatform"),
  endBroadcast: unstubbed("endBroadcast"),
  getAnalyticsDashboard: unstubbed("getAnalyticsDashboard"),
  getAnalyticsPosts: unstubbed("getAnalyticsPosts"),
  getAsset: unstubbed("getAsset"),
  getAssetPreviewUrl: unstubbed("getAssetPreviewUrl"),
  getBroadcast: unstubbed("getBroadcast"),
  getCalendar: unstubbed("getCalendar"),
  getCurrentUser: unstubbed("getCurrentUser"),
  getDistribution: unstubbed("getDistribution"),
  getDistributionAnalytics: unstubbed("getDistributionAnalytics"),
  getInstallation: unstubbed("getInstallation"),
  getOAuthSelection: unstubbed("getOAuthSelection"),
  getOnboarding: unstubbed("getOnboarding"),
  getPlatformPublishingRequirements: unstubbed("getPlatformPublishingRequirements"),
  getPost: unstubbed("getPost"),
  getPublishingPreferences: unstubbed("getPublishingPreferences"),
  getWorkspaceEntitlements: unstubbed("getWorkspaceEntitlements"),
  getReportingFeedback: unstubbed("getReportingFeedback"),
  getReportingPolicy: unstubbed("getReportingPolicy"),
  getUploadSession: unstubbed("getUploadSession"),
  listBrandProfiles: unstubbed("listBrandProfiles"),
  listMyWorkspaces: unstubbed("listMyWorkspaces"),
  listPlatformCapabilities: unstubbed("listPlatformCapabilities"),
  listPlatforms: unstubbed("listPlatforms"),
  listPosts: unstubbed("listPosts"),
  listQueues: unstubbed("listQueues"),
  listWorkspaceAudit: unstubbed("listWorkspaceAudit"),
  listWorkspaceInvitations: unstubbed("listWorkspaceInvitations"),
  listWorkspaceMembers: unstubbed("listWorkspaceMembers"),
  reactivateInstallationMember: unstubbed("reactivateInstallationMember"),
  removePostFromQueue: unstubbed("removePostFromQueue"),
  removeWorkspaceMember: unstubbed("removeWorkspaceMember"),
  resendWorkspaceInvitation: unstubbed("resendWorkspaceInvitation"),
  retryDistribution: unstubbed("retryDistribution"),
  revokeWorkspaceInvitation: unstubbed("revokeWorkspaceInvitation"),
  saveOnboarding: unstubbed("saveOnboarding"),
  schedulePost: unstubbed("schedulePost"),
  startPlatformOAuth: unstubbed("startPlatformOAuth"),
  submitReportingFeedback: unstubbed("submitReportingFeedback"),
  suspendInstallationMember: unstubbed("suspendInstallationMember"),
  transferInstallationOwnership: unstubbed("transferInstallationOwnership"),
  updateBrandProfile: unstubbed("updateBrandProfile"),
  updatePost: unstubbed("updatePost"),
  updatePublishingPreferences: unstubbed("updatePublishingPreferences"),
  updateQueue: unstubbed("updateQueue"),
  updateReportingPreferences: unstubbed("updateReportingPreferences"),
  updateScheduledDistribution: unstubbed("updateScheduledDistribution"),
  updateWorkspaceMember: unstubbed("updateWorkspaceMember"),
  updateWorkspaceName: unstubbed("updateWorkspaceName"),
};

function createApiClientServiceTest(impl?: Partial<ApiClientServiceShape>): ApiClientServiceShape {
  return { ...unstubbedShape, ...impl };
}

describe("runQueryEffect", () => {
  it("a success", async () => {
    expect(await runQueryEffect(Effect.succeed({ test: "value" }))).toEqual({ test: "value" });
  });

  it("a typed failure", async () => {
    const failure = new ExpectedTestFailure("Expected failure");

    await expect(runQueryEffect(Effect.fail(failure))).rejects.toBe(failure);
  });

  it("a defect", async () => {
    const defect = new Error("bug");

    await expect(runQueryEffect(Effect.die(defect))).rejects.toBe(defect);
  });

  it("a finalizer defect beside a typed failure", async () => {
    const defect = new Error("Catastrophic finalizer crash");
    const program = Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.die(defect));
      return yield* Effect.fail(new ExpectedTestFailure("Normal domain error"));
    });

    await expect(runQueryEffect(program)).rejects.toBe(defect);
  });

  it("an abort while running", async () => {
    const controller = new AbortController();
    const finalized: string[] = [];
    const reason = new Error("left the page");

    const running = runQueryEffect(pendingUntilAborted(finalized), { signal: controller.signal });
    controller.abort(reason);

    await expect(running).rejects.toBe(reason);
    expect(finalized).toEqual(["finalized"]);
  });

  it("a signal aborted before the start", async () => {
    const ran: string[] = [];
    const reason = new Error("already gone");

    const running = runQueryEffect(
      Effect.sync(() => ran.push("ran")),
      { signal: AbortSignal.abort(reason) },
    );

    await expect(running).rejects.toBe(reason);
    expect(ran).toEqual([]);
  });
});

describe("ApiClientService", () => {
  it("a substituted client", async () => {
    const program = Effect.gen(function* () {
      const client = yield* ApiClientService;
      return yield* client.getCurrentUser();
    }).pipe(
      Effect.provideService(
        ApiClientService,
        createApiClientServiceTest({ getCurrentUser: () => Effect.succeed(profile) }),
      ),
    );

    expect(await runQueryEffect(program)).toEqual(profile);
  });

  it("an unstubbed operation dying loudly", async () => {
    const program = Effect.gen(function* () {
      const client = yield* ApiClientService;
      return yield* client.listPosts();
    }).pipe(Effect.provideService(ApiClientService, createApiClientServiceTest()));

    await expect(runQueryEffect(program)).rejects.toThrow(
      "ApiClientService.listPosts is not stubbed in this test",
    );
  });
});
