import type { Effect } from "effect";
import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";

import { CoreApiError, toCoreApiErrorOrRethrow, type TenantServiceError } from "./api-errors";
import type { ApiWorkerEnv } from "./env";
import type { Database } from "./bindings";

export { CoreApiError, toCoreApiErrorOrRethrow };

type Schemas = components["schemas"];
type AnalyticsSnapshot = Schemas["AnalyticsSnapshot"];
type AnalyticsSummary = Schemas["AnalyticsSummary"];
type CalendarEvent = Schemas["CalendarEvent"];
type DistributionStatus = Schemas["DistributionStatus"];
type InboxComment = Schemas["InboxComment"];
type InboxResponse = Schemas["InboxResponse"];
type Platform = Schemas["Platform"];
type PlatformAccount = Schemas["PlatformAccount"];
type PlatformCapability = Schemas["PlatformCapability"];
type ReplyStatus = Schemas["ReplyStatus"];

export interface DistributionFilters {
  brandProfileId?: string;
  end?: Date;
  limit: number;
  offset: number;
  platform?: Platform;
  postId?: string;
  start?: Date;
  status?: DistributionStatus;
}

export interface DistributionPatch {
  descriptionOverride?: string | null;
  hashtags?: string[];
  scheduledAt?: Date | null;
  titleOverride?: string | null;
}

export interface InboxFilters {
  brandProfileId?: string;
  distributionId?: string;
  limit: number;
  offset: number;
  platform?: Platform;
  replyStatus?: ReplyStatus;
  unreplied?: boolean;
}

export interface AnalyticsFilters {
  accountId?: string;
  brandProfileId?: string;
  end: Date;
  format?: Schemas["AnalyticsFormat"];
  platform?: Platform;
  start: Date;
}

export interface AnalyticsPostsFilters extends AnalyticsFilters {
  limit: number;
  metric: Schemas["AnalyticsMetric"];
  offset: number;
}

export interface SnapshotFilters {
  end?: Date;
  limit: number;
  start?: Date;
}

export type IdempotentResult<T> =
  | { replayed: true; value: unknown }
  | { replayed: false; value: T };

export type CancelDistributionResult =
  | { replayed: boolean; status: 204 }
  | (IdempotentResult<Schemas["Distribution"]> & { status: 202 });

export type CoreServiceError = TenantServiceError;

export interface CoreApiService {
  analyticsPosts(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: AnalyticsPostsFilters,
  ): Effect.Effect<Schemas["AnalyticsPostsResponse"], CoreServiceError, Database>;
  dashboardAnalytics(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: AnalyticsFilters,
  ): Effect.Effect<Schemas["AnalyticsDashboard"], CoreServiceError, Database>;
  calendar(
    env: ApiWorkerEnv,
    session: SessionClaims,
    start: Date,
    end: Date,
    limit?: number,
    brandProfileId?: string,
  ): Effect.Effect<CalendarEvent[], CoreServiceError, Database>;
  disconnectPlatform(
    env: ApiWorkerEnv,
    session: SessionClaims,
    accountId: string,
    idempotencyKey: string,
  ): Effect.Effect<IdempotentResult<undefined>, CoreServiceError, Database>;
  distributionAnalytics(
    env: ApiWorkerEnv,
    session: SessionClaims,
    distributionId: string,
    filters: SnapshotFilters,
  ): Effect.Effect<AnalyticsSnapshot[], CoreServiceError, Database>;
  listDistributions(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: DistributionFilters,
  ): Effect.Effect<
    {
      distributions: Schemas["Distribution"][];
      has_more: boolean;
      limit: number;
      offset: number;
    },
    CoreServiceError,
    Database
  >;
  getDistribution(
    env: ApiWorkerEnv,
    session: SessionClaims,
    distributionId: string,
  ): Effect.Effect<Schemas["Distribution"], CoreServiceError, Database>;
  updateDistribution(
    env: ApiWorkerEnv,
    session: SessionClaims,
    distributionId: string,
    patch: DistributionPatch,
    idempotencyKey: string,
    traceparent?: string,
  ): Effect.Effect<IdempotentResult<Schemas["Distribution"]>, CoreServiceError, Database>;
  cancelDistribution(
    env: ApiWorkerEnv,
    session: SessionClaims,
    distributionId: string,
    idempotencyKey: string,
    requestId?: string,
    traceparent?: string,
  ): Effect.Effect<CancelDistributionResult, CoreServiceError, Database>;
  retryDistribution(
    env: ApiWorkerEnv,
    session: SessionClaims,
    distributionId: string,
    idempotencyKey: string,
    requestId?: string,
    traceparent?: string,
  ): Effect.Effect<IdempotentResult<Schemas["Distribution"]>, CoreServiceError, Database>;
  inbox(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: InboxFilters,
  ): Effect.Effect<InboxResponse, CoreServiceError, Database>;
  listPlatformAccounts(
    env: ApiWorkerEnv,
    session: SessionClaims,
    brandProfileId?: string,
  ): Effect.Effect<PlatformAccount[], CoreServiceError, Database>;
  platformCapabilities(): PlatformCapability[];
  replyToComment(
    env: ApiWorkerEnv,
    session: SessionClaims,
    commentId: string,
    brandProfileId: string,
    text: string,
    idempotencyKey: string,
    requestId?: string,
    traceparent?: string,
  ): Effect.Effect<IdempotentResult<InboxComment>, CoreServiceError, Database>;
  summaryAnalytics(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: AnalyticsFilters,
  ): Effect.Effect<AnalyticsSummary, CoreServiceError, Database>;
}
