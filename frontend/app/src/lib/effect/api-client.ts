import { Context, Effect } from "effect";

import * as api from "../api";
import type { ApiError } from "../api";

export type ApiClientError = ApiError;

type ApiClientEffect<T> = Effect.Effect<T, ApiClientError>;

const WORKSPACE_SCOPED_OPERATIONS = [
  "abortUploadSession",
  "cancelDistribution",
  "cancelOAuthSelection",
  "completeUploadSession",
  "confirmOAuthSelection",
  "createBrandProfile",
  "createPost",
  "createQueue",
  "createUploadPartUrls",
  "createUploadSession",
  "deleteBrandProfile",
  "deletePost",
  "deleteQueue",
  "disconnectPlatform",
  "endBroadcast",
  "getAnalyticsDashboard",
  "getAnalyticsPosts",
  "getAsset",
  "getAssetPreviewUrl",
  "getBroadcast",
  "getCalendar",
  "getCurrentUser",
  "getDistribution",
  "getDistributionAnalytics",
  "getOAuthSelection",
  "getPlatformPublishingRequirements",
  "getPost",
  "getPublishingPreferences",
  "getUploadSession",
  "listBrandProfiles",
  "listPlatformCapabilities",
  "listPlatforms",
  "listPosts",
  "listQueues",
  "removePostFromQueue",
  "retryDistribution",
  "schedulePost",
  "startPlatformOAuth",
  "updateBrandProfile",
  "updatePost",
  "updatePublishingPreferences",
  "updateQueue",
  "updateScheduledDistribution",
] as const;

const DIRECT_OPERATIONS = [
  "acceptWorkspaceInvitation",
  "completeOnboarding",
  "createWorkspaceInvitation",
  "deleteInstallationMember",
  "getInstallation",
  "getOnboarding",
  "getReportingFeedback",
  "getReportingPolicy",
  "listWorkspaceAudit",
  "listWorkspaceInvitations",
  "listWorkspaceMembers",
  "reactivateInstallationMember",
  "removeWorkspaceMember",
  "resendWorkspaceInvitation",
  "revokeWorkspaceInvitation",
  "saveOnboarding",
  "submitReportingFeedback",
  "suspendInstallationMember",
  "transferInstallationOwnership",
  "updateReportingPreferences",
  "updateWorkspaceMember",
  "updateWorkspaceName",
] as const;

type WorkspaceScopedOperationName = (typeof WORKSPACE_SCOPED_OPERATIONS)[number];
type DirectOperationName = (typeof DIRECT_OPERATIONS)[number];

type DropWorkspaceParam<Fn> = Fn extends (
  workspaceId: string | null,
  ...rest: infer Args
) => Effect.Effect<infer Result, ApiError>
  ? (...args: Args) => ApiClientEffect<Result>
  : never;

type LiftDirectOperation<Fn> = Fn extends (
  ...args: infer Args
) => Effect.Effect<infer Result, ApiError>
  ? (...args: Args) => ApiClientEffect<Result>
  : never;

export type ApiClientServiceShape = {
  readonly [K in WorkspaceScopedOperationName]: DropWorkspaceParam<(typeof api)[K]>;
} & {
  readonly [K in DirectOperationName]: LiftDirectOperation<(typeof api)[K]>;
};

export class ApiClientService extends Context.Service<ApiClientService, ApiClientServiceShape>()(
  "ApiClientService",
) {}

type WorkspaceScopedOperations = Pick<ApiClientServiceShape, WorkspaceScopedOperationName>;
type DirectOperations = Pick<ApiClientServiceShape, DirectOperationName>;

function scopedOperations(workspaceId: string | null): WorkspaceScopedOperations {
  return {
    abortUploadSession: (...args) => api.abortUploadSession(workspaceId, ...args),
    cancelDistribution: (...args) => api.cancelDistribution(workspaceId, ...args),
    cancelOAuthSelection: (...args) => api.cancelOAuthSelection(workspaceId, ...args),
    completeUploadSession: (...args) => api.completeUploadSession(workspaceId, ...args),
    confirmOAuthSelection: (...args) => api.confirmOAuthSelection(workspaceId, ...args),
    createBrandProfile: (...args) => api.createBrandProfile(workspaceId, ...args),
    createPost: (...args) => api.createPost(workspaceId, ...args),
    createQueue: (...args) => api.createQueue(workspaceId, ...args),
    createUploadPartUrls: (...args) => api.createUploadPartUrls(workspaceId, ...args),
    createUploadSession: (...args) => api.createUploadSession(workspaceId, ...args),
    deleteBrandProfile: (...args) => api.deleteBrandProfile(workspaceId, ...args),
    deletePost: (...args) => api.deletePost(workspaceId, ...args),
    deleteQueue: (...args) => api.deleteQueue(workspaceId, ...args),
    disconnectPlatform: (...args) => api.disconnectPlatform(workspaceId, ...args),
    endBroadcast: (...args) => api.endBroadcast(workspaceId, ...args),
    getAnalyticsDashboard: (...args) => api.getAnalyticsDashboard(workspaceId, ...args),
    getAnalyticsPosts: (...args) => api.getAnalyticsPosts(workspaceId, ...args),
    getAsset: (...args) => api.getAsset(workspaceId, ...args),
    getAssetPreviewUrl: (...args) => api.getAssetPreviewUrl(workspaceId, ...args),
    getBroadcast: (...args) => api.getBroadcast(workspaceId, ...args),
    getCalendar: (...args) => api.getCalendar(workspaceId, ...args),
    getCurrentUser: (...args) => api.getCurrentUser(workspaceId, ...args),
    getDistribution: (...args) => api.getDistribution(workspaceId, ...args),
    getDistributionAnalytics: (...args) => api.getDistributionAnalytics(workspaceId, ...args),
    getOAuthSelection: (...args) => api.getOAuthSelection(workspaceId, ...args),
    getPlatformPublishingRequirements: (...args) =>
      api.getPlatformPublishingRequirements(workspaceId, ...args),
    getPost: (...args) => api.getPost(workspaceId, ...args),
    getPublishingPreferences: (...args) => api.getPublishingPreferences(workspaceId, ...args),
    getUploadSession: (...args) => api.getUploadSession(workspaceId, ...args),
    listBrandProfiles: (...args) => api.listBrandProfiles(workspaceId, ...args),
    listPlatformCapabilities: (...args) => api.listPlatformCapabilities(workspaceId, ...args),
    listPlatforms: (...args) => api.listPlatforms(workspaceId, ...args),
    listPosts: (...args) => api.listPosts(workspaceId, ...args),
    listQueues: (...args) => api.listQueues(workspaceId, ...args),
    removePostFromQueue: (...args) => api.removePostFromQueue(workspaceId, ...args),
    retryDistribution: (...args) => api.retryDistribution(workspaceId, ...args),
    schedulePost: (...args) => api.schedulePost(workspaceId, ...args),
    startPlatformOAuth: (...args) => api.startPlatformOAuth(workspaceId, ...args),
    updateBrandProfile: (...args) => api.updateBrandProfile(workspaceId, ...args),
    updatePost: (...args) => api.updatePost(workspaceId, ...args),
    updatePublishingPreferences: (...args) => api.updatePublishingPreferences(workspaceId, ...args),
    updateQueue: (...args) => api.updateQueue(workspaceId, ...args),
    updateScheduledDistribution: (...args) => api.updateScheduledDistribution(workspaceId, ...args),
  };
}

function directOperations(): DirectOperations {
  return {
    acceptWorkspaceInvitation: (...args) => api.acceptWorkspaceInvitation(...args),
    completeOnboarding: (...args) => api.completeOnboarding(...args),
    createWorkspaceInvitation: (...args) => api.createWorkspaceInvitation(...args),
    deleteInstallationMember: (...args) => api.deleteInstallationMember(...args),
    getInstallation: (...args) => api.getInstallation(...args),
    getOnboarding: (...args) => api.getOnboarding(...args),
    getReportingFeedback: (...args) => api.getReportingFeedback(...args),
    getReportingPolicy: (...args) => api.getReportingPolicy(...args),
    listWorkspaceAudit: (...args) => api.listWorkspaceAudit(...args),
    listWorkspaceInvitations: (...args) => api.listWorkspaceInvitations(...args),
    listWorkspaceMembers: (...args) => api.listWorkspaceMembers(...args),
    reactivateInstallationMember: (...args) => api.reactivateInstallationMember(...args),
    removeWorkspaceMember: (...args) => api.removeWorkspaceMember(...args),
    resendWorkspaceInvitation: (...args) => api.resendWorkspaceInvitation(...args),
    revokeWorkspaceInvitation: (...args) => api.revokeWorkspaceInvitation(...args),
    saveOnboarding: (...args) => api.saveOnboarding(...args),
    submitReportingFeedback: (...args) => api.submitReportingFeedback(...args),
    suspendInstallationMember: (...args) => api.suspendInstallationMember(...args),
    transferInstallationOwnership: (...args) => api.transferInstallationOwnership(...args),
    updateReportingPreferences: (...args) => api.updateReportingPreferences(...args),
    updateWorkspaceMember: (...args) => api.updateWorkspaceMember(...args),
    updateWorkspaceName: (...args) => api.updateWorkspaceName(...args),
  };
}

export function buildLiveApiClientService(workspaceId: string | null): ApiClientServiceShape {
  return { ...scopedOperations(workspaceId), ...directOperations() };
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
  createWorkspaceInvitation: unstubbed("createWorkspaceInvitation"),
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
  getReportingFeedback: unstubbed("getReportingFeedback"),
  getReportingPolicy: unstubbed("getReportingPolicy"),
  getUploadSession: unstubbed("getUploadSession"),
  listBrandProfiles: unstubbed("listBrandProfiles"),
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

export function createApiClientServiceTest(
  impl?: Partial<ApiClientServiceShape>,
): ApiClientServiceShape {
  return { ...unstubbedShape, ...impl };
}
