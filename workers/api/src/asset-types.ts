import type { Effect } from "effect";
import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { isoDateTime } from "@meltiply/domain";
import type {
  DatabaseError,
  ActiveOrganizationRequiredError,
  InvalidRequestError,
  NotFoundError,
  StorageUnavailableError,
} from "@meltiply/domain";
import type { StorageService } from "@meltiply/storage";

import type { CoreApiError } from "./api-errors";
import type { ApiWorkerEnv } from "./env";
import type { Database } from "./bindings";

type Schemas = components["schemas"];

const ASSET_COLUMN_NAMES = [
  "id",
  "org_id",
  "brand_profile_id",
  "uploaded_by",
  "asset_type",
  "title",
  "duration_sec",
  "file_size",
  "mime_type",
  "width",
  "height",
  "status",
  "failure_code",
  "failure_message",
  "failure_retryable",
  "failure_at",
  "created_at",
  "updated_at",
] as const;

export function assetSelectColumns(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return ASSET_COLUMN_NAMES.map((column) => `${prefix}${column}`).join(", ");
}

export interface AssetRow extends Record<string, unknown> {
  asset_type: Schemas["AssetType"];
  brand_profile_id: string;
  created_at: Date | string;
  duration_sec: number | string | null;
  failure_at: Date | string | null;
  failure_code: string | null;
  failure_message: string | null;
  failure_retryable: boolean | null;
  file_size: number | string | null;
  height: number | string | null;
  id: string;
  mime_type: string | null;
  org_id: string;
  status: Schemas["AssetStatus"];
  title: string;
  updated_at: Date | string;
  uploaded_by: string | null;
  width: number | string | null;
}

function number(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

export function mapAsset(row: AssetRow): Schemas["Asset"] {
  return {
    asset_type: row.asset_type,
    brand_profile_id: row.brand_profile_id,
    created_at: isoDateTime(row.created_at),
    download_url: null,
    duration_sec: number(row.duration_sec),
    failure:
      row.failure_code && row.failure_message && row.failure_at
        ? {
            code: row.failure_code,
            last_occurred_at: isoDateTime(row.failure_at),
            message: row.failure_message,
            retryable: row.failure_retryable ?? false,
          }
        : null,
    file_size: number(row.file_size),
    height: number(row.height),
    id: row.id,
    mime_type: row.mime_type,
    org_id: row.org_id,
    status: row.status,
    thumbnail_url: null,
    title: row.title,
    updated_at: isoDateTime(row.updated_at),
    uploaded_by: row.uploaded_by,
    width: number(row.width),
  };
}

interface AssetResult {
  replayed: boolean;
  value: Schemas["Asset"];
}

interface UploadSessionResult {
  replayed: boolean;
  value: Schemas["UploadSessionResponse"];
}

export type AssetServiceError =
  | CoreApiError
  | ActiveOrganizationRequiredError
  | DatabaseError
  | StorageUnavailableError
  | InvalidRequestError
  | NotFoundError;

export type BoundAssetApiService = {
  [K in keyof AssetApiService]: AssetApiService[K] extends (
    ...args: infer Args
  ) => Effect.Effect<infer Value, infer ServiceError, infer Services>
    ? (...args: Args) => Effect.Effect<Value, ServiceError, Exclude<Services, StorageService>>
    : AssetApiService[K];
};

export interface AssetApiService {
  abortUploadSession(
    env: ApiWorkerEnv,
    session: SessionClaims,
    sessionId: string,
    idempotencyKey: string,
  ): Effect.Effect<{ replayed: boolean }, AssetServiceError, Database | StorageService>;
  completeUploadSession(
    env: ApiWorkerEnv,
    session: SessionClaims,
    sessionId: string,
    input: Schemas["CompleteUploadRequest"],
    idempotencyKey: string,
    requestId?: string,
  ): Effect.Effect<AssetResult, AssetServiceError, Database | StorageService>;
  createUploadPartUrls(
    env: ApiWorkerEnv,
    session: SessionClaims,
    sessionId: string,
    input: Schemas["CreateUploadPartsRequest"],
    idempotencyKey: string,
  ): Effect.Effect<
    Schemas["CreateUploadPartsResponse"],
    AssetServiceError,
    Database | StorageService
  >;
  createUploadSession(
    env: ApiWorkerEnv,
    session: SessionClaims,
    input: Schemas["CreateUploadSessionRequest"],
    idempotencyKey: string,
    requestId?: string,
  ): Effect.Effect<UploadSessionResult, AssetServiceError, Database | StorageService>;
  getAsset(
    env: ApiWorkerEnv,
    session: SessionClaims,
    assetId: string,
  ): Effect.Effect<Schemas["Asset"], AssetServiceError, Database>;
  getAssetDownloadUrl(
    env: ApiWorkerEnv,
    session: SessionClaims,
    assetId: string,
  ): Effect.Effect<Schemas["SignedUrlResponse"], AssetServiceError, Database | StorageService>;
  getAssetPreviewUrl(
    env: ApiWorkerEnv,
    session: SessionClaims,
    assetId: string,
  ): Effect.Effect<Schemas["SignedUrlResponse"], AssetServiceError, Database | StorageService>;
  getUploadSession(
    env: ApiWorkerEnv,
    session: SessionClaims,
    sessionId: string,
  ): Effect.Effect<
    Schemas["UploadSessionDetailResponse"],
    AssetServiceError,
    Database | StorageService
  >;
}
