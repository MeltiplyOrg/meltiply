import type { Effect } from "effect";
import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import type { ParsedPostProviderOptions } from "@meltiply/providers";

import type { TenantServiceError } from "./api-errors";
import type { IdempotentResult } from "./core-types";
import type { ApiWorkerEnv } from "./env";
import type { Database } from "./bindings";

type Schemas = components["schemas"];

interface PostFilters {
  brandProfileId?: string;
  queueId?: string;
  queueWindow?: { start: Date; end: Date };
  limit: number;
  offset: number;
  status?: Schemas["PostStatus"];
}

export type PostProviderOptions = ParsedPostProviderOptions;

export interface MutationCorrelation {
  requestId?: string;
  traceparent?: string;
}

interface PostTargetInput {
  attachmentIds?: string[] | null;
  descriptionOverride?: string | null;
  hashtags?: string[];
  platformAccountId: string;
  providerOptions?: PostProviderOptions;
  signature?: string | null;
  titleOverride?: string | null;
}

interface CreatePostInput {
  attachmentIds?: string[];
  brandProfileId: string;
  defaultText?: string;
  targets?: PostTargetInput[];
  title?: string;
}

interface UpdatePostInput {
  attachmentIds?: string[];
  brandProfileId: string;
  defaultText?: string;
  targets?: PostTargetInput[];
  title?: string;
}

type SchedulePostInput = {
  brandProfileId: string;
  targets?: PostTargetInput[];
} & ({ scheduledAt: Date | null; queueId?: never } | { queueId: string; scheduledAt?: never });
interface DeletePostInput {
  brandProfileId: string;
}

export type PostServiceError = TenantServiceError;

export interface PostApiService {
  createPost(
    env: ApiWorkerEnv,
    session: SessionClaims,
    input: CreatePostInput,
    idempotencyKey: string,
    requestId?: string,
  ): Effect.Effect<IdempotentResult<Schemas["Post"]>, PostServiceError, Database>;
  deletePost(
    env: ApiWorkerEnv,
    session: SessionClaims,
    postId: string,
    input: DeletePostInput,
    idempotencyKey: string,
    requestId?: string,
  ): Effect.Effect<IdempotentResult<Schemas["Post"]>, PostServiceError, Database>;
  getPost(
    env: ApiWorkerEnv,
    session: SessionClaims,
    postId: string,
  ): Effect.Effect<Schemas["Post"], PostServiceError, Database>;
  listPosts(
    env: ApiWorkerEnv,
    session: SessionClaims,
    filters: PostFilters,
  ): Effect.Effect<Schemas["PostListResponse"], PostServiceError, Database>;
  schedulePost(
    env: ApiWorkerEnv,
    session: SessionClaims,
    postId: string,
    input: SchedulePostInput,
    idempotencyKey: string,
    correlation?: MutationCorrelation,
  ): Effect.Effect<IdempotentResult<Schemas["Post"]>, PostServiceError, Database>;
  updatePost(
    env: ApiWorkerEnv,
    session: SessionClaims,
    postId: string,
    input: UpdatePostInput,
    idempotencyKey: string,
    requestId?: string,
  ): Effect.Effect<IdempotentResult<Schemas["Post"]>, PostServiceError, Database>;
}

export type {
  CreatePostInput,
  DeletePostInput,
  PostFilters,
  PostTargetInput,
  SchedulePostInput,
  UpdatePostInput,
};
