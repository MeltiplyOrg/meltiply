import { ASSET_UPLOAD_POLICY, isUuid } from "@meltiply/domain";
import { z } from "zod";

import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const timestamp = z.string().meta({ format: "date-time" });
const uri = z.string().meta({ format: "uri" });
const uuid = z.string().meta({ format: "uuid" });

const filenameRule = "filename must contain 1 to 255 characters.";
const contentTypeRule = "content_type must contain 3 to 100 characters.";
const titleRule = "title must contain 1 to 200 characters.";
const partNumberRule = "part_numbers must be an array of integers between 1 and 10000.";
const partNumbersRule = `part_numbers must contain 1 to ${ASSET_UPLOAD_POLICY.maxPartUrlBatch} unique values.`;
const completedPartRule = "Every completed part requires an integer part_number and string etag.";
const completedPartsRule = "parts must contain 2 to 10000 items.";

const assetType = z.enum(["image", "video"], { error: "asset_type must be image or video." });
export const AssetType = assetType.meta({ id: "AssetType" });

const AssetStatus = z
  .enum(["pending_upload", "uploading", "processing", "ready", "failed", "deleting", "deleted"])
  .meta({ id: "AssetStatus" });

export const FailureSummary = z
  .strictObject({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    last_occurred_at: timestamp,
  })
  .meta({ id: "FailureSummary" });

export const Asset = z
  .strictObject({
    id: uuid,
    org_id: uuid,
    brand_profile_id: z
      .string()
      .meta({ description: "Brand Profile that owns this Asset.", format: "uuid" }),
    uploaded_by: z.string().nullable().meta({ format: "uuid" }),
    asset_type: AssetType,
    title: z.string().min(1).max(200),
    status: AssetStatus,
    file_size: z.int().min(0).nullable(),
    mime_type: z.string().nullable(),
    width: z.int().min(0).nullable(),
    height: z.int().min(0).nullable(),
    duration_sec: z.number().min(0).nullable(),
    thumbnail_url: z.string().nullable().meta({ format: "uri" }),
    download_url: z.string().nullable().meta({ format: "uri" }),
    failure: z.lazy(() => FailureSummary).nullable(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "Asset" });

const CreateUploadSessionRequest = z
  .strictObject({
    asset_type: assetType,
    brand_profile_id: z
      .string({ error: "brand_profile_id must be a string." })
      .refine(isUuid, "brand_profile_id must be a valid UUID.")
      .meta({
        description: "Active Brand Profile that will own the uploaded Asset.",
        format: "uuid",
      }),
    filename: z
      .string({ error: "filename must be a string." })
      .min(1, filenameRule)
      .max(255, filenameRule),
    content_type: z
      .string({ error: "content_type must be a string." })
      .min(3, contentTypeRule)
      .max(100, contentTypeRule),
    file_size: z
      .int({ error: "file_size must be a positive safe integer." })
      .min(1, "file_size must be a positive safe integer."),
    title: z.string({ error: "title must be a string." }).min(1, titleRule).max(200, titleRule),
  })
  .meta({ id: "CreateUploadSessionRequest" });

const SignedRequest = z
  .strictObject({
    url: uri,
    method: z.enum(["PUT"]),
    headers: z.record(z.string(), z.string()),
    expires_at: timestamp,
  })
  .meta({ id: "SignedRequest" });

const MultipartInfo = z
  .strictObject({
    part_size: z.int().min(5_242_880),
    part_count: z.int().min(2).max(10_000),
    max_parallel_parts: z.int().min(1).max(16),
  })
  .meta({ id: "MultipartInfo" });

const UploadSession = z
  .strictObject({
    id: uuid,
    asset_id: uuid,
    strategy: z.enum(["single", "multipart"]),
    status: z.enum(["created", "uploading", "completing", "completed", "aborted", "expired"]),
    expires_at: timestamp,
    content_type: z.string(),
    file_size: z.int().min(1),
    single_upload: z.lazy(() => SignedRequest).nullable(),
    multipart: z.lazy(() => MultipartInfo).nullable(),
  })
  .meta({ id: "UploadSession" });

const UploadedPart = z
  .strictObject({
    part_number: z.int().min(1),
    etag: z.string(),
    size: z.int().min(1),
  })
  .meta({ id: "UploadedPart" });

const UploadSessionResponse = z
  .strictObject({
    asset: Asset,
    upload_session: UploadSession,
  })
  .meta({ id: "UploadSessionResponse" });

const UploadSessionDetailResponse = z
  .strictObject({
    asset: Asset,
    upload_session: UploadSession,
    uploaded_parts: z.array(UploadedPart),
  })
  .meta({ id: "UploadSessionDetailResponse" });

const CreateUploadPartsRequest = z
  .strictObject({
    part_numbers: z
      .array(z.int({ error: partNumberRule }).min(1, partNumberRule).max(10_000, partNumberRule), {
        error: partNumberRule,
      })
      .min(1, partNumbersRule)
      .max(ASSET_UPLOAD_POLICY.maxPartUrlBatch, partNumbersRule)
      .refine((values) => new Set(values).size === values.length, partNumbersRule)
      .meta({ uniqueItems: true }),
  })
  .meta({ id: "CreateUploadPartsRequest" });

const SignedPart = z
  .strictObject({
    url: uri,
    method: z.enum(["PUT"]),
    headers: z.record(z.string(), z.string()),
    expires_at: timestamp,
    part_number: z.int().min(1),
  })
  .meta({ id: "SignedPart" });

const CreateUploadPartsResponse = z
  .strictObject({
    parts: z.array(SignedPart),
  })
  .meta({ id: "CreateUploadPartsResponse" });

const CompletedPart = z
  .strictObject(
    {
      part_number: z
        .int({ error: completedPartRule })
        .min(1, "Every completed part requires a positive integer part_number."),
      etag: z
        .string({ error: completedPartRule })
        .min(1, "Every completed part requires a non-empty string etag."),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys"
          ? "The request contains an unknown field."
          : completedPartRule,
    },
  )
  .meta({ id: "CompletedPart" });

const CompleteUploadRequest = z
  .strictObject({
    parts: z
      .array(CompletedPart, { error: "parts must be an array." })
      .min(2, completedPartsRule)
      .max(10_000, completedPartsRule)
      .optional(),
  })
  .meta({ id: "CompleteUploadRequest" });

const SignedUrlResponse = z
  .strictObject({
    url: uri,
    expires_at: timestamp,
  })
  .meta({ id: "SignedUrlResponse" });

const sessionParams = z.object({
  session_id: z
    .string()
    .refine(isUuid, "session_id must be a valid UUID.")
    .meta({ format: "uuid" }),
});

const assetParams = z.object({
  asset_id: z.string().refine(isUuid, "asset_id must be a valid UUID.").meta({ format: "uuid" }),
});

export const createUploadSession = defineMutation({
  method: "post",
  path: "/asset-upload-sessions",
  operationId: "createUploadSession",
  summary: "Create a direct single or multipart R2 upload session",
  params: noInput,
  body: CreateUploadSessionRequest,
  status: 201,
  success: { description: "Upload session and pending asset.", schema: UploadSessionResponse },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [400, 401, 403, 409, 413, 415, 422],
});

export const getUploadSession = defineQuery({
  method: "get",
  path: "/asset-upload-sessions/{session_id}",
  operationId: "getUploadSession",
  summary: "Get resumable upload state",
  params: sessionParams,
  query: noInput,
  status: 200,
  success: {
    description: "Upload session, asset, and authoritative uploaded parts.",
    schema: UploadSessionDetailResponse,
  },
  errors: [401, 404],
});

export const abortUploadSession = defineMutation({
  method: "delete",
  path: "/asset-upload-sessions/{session_id}",
  operationId: "abortUploadSession",
  summary: "Abort a single or multipart upload",
  params: sessionParams,
  body: noInput,
  status: 204,
  success: { description: "Upload aborted or prior abort replayed.", schema: noInput },
  errors: [401, 404, 409],
});

export const createUploadPartUrls = defineMutation({
  method: "post",
  path: "/asset-upload-sessions/{session_id}/parts",
  operationId: "createUploadPartUrls",
  summary: "Sign a bounded set of multipart upload parts",
  params: sessionParams,
  body: CreateUploadPartsRequest,
  status: 200,
  success: { description: "Signed part requests.", schema: CreateUploadPartsResponse },
  errors: [400, 401, 404, 409, 422],
});

export const completeUploadSession = defineMutation({
  method: "post",
  path: "/asset-upload-sessions/{session_id}/complete",
  operationId: "completeUploadSession",
  summary: "Complete and authoritatively verify an upload",
  params: sessionParams,
  body: CompleteUploadRequest,
  bodyOptional: true,
  status: 202,
  success: { description: "Verified asset accepted for processing.", schema: Asset },
  errors: [400, 401, 403, 404, 409, 413, 415, 422],
});

export const getAsset = defineQuery({
  method: "get",
  path: "/assets/{asset_id}",
  operationId: "getAsset",
  summary: "Get an asset",
  params: assetParams,
  query: noInput,
  status: 200,
  success: { description: "Asset.", schema: Asset },
  errors: [401, 404],
});

function signedAssetUrl(details: {
  readonly path: `/${string}`;
  readonly operationId: string;
  readonly summary: string;
  readonly description: string;
}) {
  const { description, ...operation } = details;
  return defineQuery({
    ...operation,
    method: "get",
    params: assetParams,
    query: noInput,
    status: 200,
    success: { description, schema: SignedUrlResponse },
    errors: [401, 404, 409],
  });
}

export const getAssetDownloadUrl = signedAssetUrl({
  path: "/assets/{asset_id}/download-url",
  operationId: "getAssetDownloadUrl",
  summary: "Get a short-lived private asset download URL",
  description: "Signed download URL.",
});

export const getAssetPreviewUrl = signedAssetUrl({
  path: "/assets/{asset_id}/preview-url",
  operationId: "getAssetPreviewUrl",
  summary: "Get a short-lived private asset preview URL",
  description: "Signed inline preview URL.",
});

export const assetRoutes: RouteFamily = {
  tag: "Assets",
  prefix: "/assets",
  additionalPrefixes: ["/asset-upload-sessions"],
  pathParameters: { asset_id: "AssetId", session_id: "SessionId" },
  operations: [
    createUploadSession,
    getUploadSession,
    abortUploadSession,
    createUploadPartUrls,
    completeUploadSession,
    getAsset,
    getAssetDownloadUrl,
    getAssetPreviewUrl,
  ],
};
