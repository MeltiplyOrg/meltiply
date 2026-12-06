import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { ASSET_UPLOAD_POLICY } from "@meltiply/domain";
import { Effect, Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import { createApiApp } from "../src/app";
import { completeUploadFingerprint } from "../src/asset-service";
import type { AssetApiService } from "../src/asset-types";
import { fakeCoreService, fakeEnv } from "../test-support/fakes";

type Schemas = components["schemas"];

const organizationId = "00000000-0000-4000-8000-000000000001";
const brandProfileId = "00000000-0000-4000-8000-000000000111";
const assetId = "00000000-0000-4000-8000-000000000222";
const sessionId = "00000000-0000-4000-8000-000000000333";
const userId = "00000000-0000-4000-8000-000000000011";

const sessionsCollection = "/api/v1/asset-upload-sessions";
const sessionItem = `${sessionsCollection}/${sessionId}`;
const sessionParts = `${sessionItem}/parts`;
const sessionComplete = `${sessionItem}/complete`;
const assetItem = `/api/v1/assets/${assetId}`;
const assetDownload = `${assetItem}/download-url`;
const assetPreview = `${assetItem}/preview-url`;

const validCreate = {
  asset_type: "image",
  brand_profile_id: brandProfileId,
  filename: "launch.png",
  content_type: "image/png",
  file_size: 1024,
  title: "Launch image",
};

const claims: SessionClaims = {
  organizationId,
  organizationRole: "editor",
  subject: "subject-alpha",
  userId,
};

const assetSample: Schemas["Asset"] = {
  asset_type: "image",
  brand_profile_id: brandProfileId,
  created_at: "2026-02-01T00:00:00.000Z",
  download_url: null,
  duration_sec: null,
  failure: null,
  file_size: 1024,
  height: null,
  id: assetId,
  mime_type: "image/png",
  org_id: organizationId,
  status: "pending_upload",
  thumbnail_url: null,
  title: "Launch image",
  updated_at: "2026-02-01T00:00:00.000Z",
  uploaded_by: userId,
  width: null,
};

const uploadSessionSample: Schemas["UploadSession"] = {
  asset_id: assetId,
  content_type: "image/png",
  expires_at: "2026-02-02T00:00:00.000Z",
  file_size: 1024,
  id: sessionId,
  multipart: null,
  single_upload: {
    expires_at: "2026-02-01T00:15:00.000Z",
    headers: { "Content-Type": "image/png" },
    method: "PUT",
    url: "https://assets.example/upload",
  },
  status: "created",
  strategy: "single",
};

const signedUrlSample: Schemas["SignedUrlResponse"] = {
  expires_at: "2026-02-01T00:15:00.000Z",
  url: "https://assets.example/signed",
};

function defaultAssetService(overrides: Partial<AssetApiService> = {}): AssetApiService {
  return {
    abortUploadSession: () => Effect.succeed({ replayed: false }),
    completeUploadSession: () =>
      Effect.succeed({ replayed: false, value: { ...assetSample, status: "processing" } }),
    createUploadPartUrls: () =>
      Effect.succeed({
        parts: [
          {
            expires_at: "2026-02-01T00:15:00.000Z",
            headers: { "Content-Type": "video/mp4" },
            method: "PUT",
            part_number: 1,
            url: "https://assets.example/part-1",
          },
        ],
      }),
    createUploadSession: () =>
      Effect.succeed({
        replayed: false,
        value: { asset: assetSample, upload_session: uploadSessionSample },
      }),
    getAsset: () => Effect.succeed(assetSample),
    getAssetDownloadUrl: () => Effect.succeed(signedUrlSample),
    getAssetPreviewUrl: () => Effect.succeed(signedUrlSample),
    getUploadSession: () =>
      Effect.succeed({
        asset: assetSample,
        upload_session: uploadSessionSample,
        uploaded_parts: [],
      }),
    ...overrides,
  };
}

function app(overrides: Partial<AssetApiService> = {}) {
  return createApiApp({
    assetService: defaultAssetService(overrides),
    coreService: fakeCoreService(),
    resolveActor: async () => ({
      authUserId: claims.subject,
      claims,
      displayName: "Alpha",
      email: "alpha@example.test",
      isInstallationOwner: false,
      role: "editor",
      userId,
      workspace: { id: organizationId, name: "Alpha", slug: "alpha" },
    }),
    verifyJwtToken: async () => ({
      email: "alpha@example.test",
      name: "Alpha",
      subject: claims.subject,
    }),
  });
}

interface Call {
  body?: unknown;
  key?: string | null;
  method: string;
  overrides?: Partial<AssetApiService>;
  path: string;
}

async function send({ body, key = "key-1", method, overrides, path }: Call) {
  const response = await app(overrides).request(
    path,
    {
      body: body === undefined || Predicate.isString(body) ? body : JSON.stringify(body),
      headers: {
        Authorization: "Bearer test-only.jwt",
        "X-Request-ID": "request-1",
        ...(key === null ? {} : { "Idempotency-Key": key }),
      },
      method,
    },
    fakeEnv({ ENVIRONMENT: "test" }),
  );
  return {
    headers: response.headers,
    status: response.status,
    text: await response.text(),
  };
}

const envelope = (code: string, message: string) =>
  `{"error":{"code":"${code}","details":[],"issues":[],"message":"${message}","request_id":"request-1","retryable":false}}`;

const invalid = (message: string) => ({
  status: 400,
  text: envelope("validation_error", message),
});

const unknownField = "The request contains an unknown field.";
const filenameRule = "filename must contain 1 to 255 characters.";
const contentTypeRule = "content_type must contain 3 to 100 characters.";
const titleRule = "title must contain 1 to 200 characters.";
const partNumberRule = "part_numbers must be an array of integers between 1 and 10000.";
const partNumbersRule = `part_numbers must contain 1 to ${ASSET_UPLOAD_POLICY.maxPartUrlBatch} unique values.`;
const completedPartRule = "Every completed part requires an integer part_number and string etag.";
const completedPartsRule = "parts must contain 2 to 10000 items.";

describe("Asset request errors are byte-stable", () => {
  it.each<[unknown, string]>([
    [{ ...validCreate, extra: 1 }, unknownField],
    [
      '{"asset_type":"image","brand_profile_id":"00000000-0000-4000-8000-000000000111","filename":"a.png","content_type":"image/png","file_size":1,"title":"A","__proto__":1}',
      unknownField,
    ],
    [{ extra: 1, asset_type: "audio" }, unknownField],
    [{}, "asset_type must be image or video."],
    [{ ...validCreate, asset_type: "audio" }, "asset_type must be image or video."],
    [{ ...validCreate, asset_type: 5 }, "asset_type must be image or video."],
    [{ ...validCreate, brand_profile_id: 5 }, "brand_profile_id must be a string."],
    [{ ...validCreate, brand_profile_id: "nope" }, "brand_profile_id must be a valid UUID."],
    [{ ...validCreate, filename: 5 }, "filename must be a string."],
    [{ ...validCreate, filename: "" }, filenameRule],
    [{ ...validCreate, filename: "a".repeat(256) }, filenameRule],
    [{ ...validCreate, content_type: 5 }, "content_type must be a string."],
    [{ ...validCreate, content_type: "ab" }, contentTypeRule],
    [{ ...validCreate, content_type: "a".repeat(101) }, contentTypeRule],
    [{ ...validCreate, file_size: "10" }, "file_size must be a positive safe integer."],
    [{ ...validCreate, file_size: 1.5 }, "file_size must be a positive safe integer."],
    [{ ...validCreate, file_size: 0 }, "file_size must be a positive safe integer."],
    [
      { ...validCreate, file_size: Number.MAX_SAFE_INTEGER + 1 },
      "file_size must be a positive safe integer.",
    ],
    [{ ...validCreate, title: 5 }, "title must be a string."],
    [{ ...validCreate, title: "" }, titleRule],
    [{ ...validCreate, title: "a".repeat(201) }, titleRule],
  ])("rejects create upload session body %j", async (body, message) => {
    const response = await send({ body, method: "POST", path: sessionsCollection });
    expect({ status: response.status, text: response.text }).toEqual(invalid(message));
  });

  it.each<[unknown, string]>([
    [{ part_numbers: [1], extra: 1 }, unknownField],
    ['{"part_numbers":[1],"__proto__":1}', unknownField],
    [{}, partNumberRule],
    [{ part_numbers: "1" }, partNumberRule],
    [{ part_numbers: [1.5] }, partNumberRule],
    [{ part_numbers: [0] }, partNumberRule],
    [{ part_numbers: [10_001] }, partNumberRule],
    [{ part_numbers: [] }, partNumbersRule],
    [
      {
        part_numbers: Array.from(
          { length: ASSET_UPLOAD_POLICY.maxPartUrlBatch + 1 },
          (_, index) => index + 1,
        ),
      },
      partNumbersRule,
    ],
    [{ part_numbers: [2, 2] }, partNumbersRule],
  ])("rejects upload part URL request %j", async (body, message) => {
    const response = await send({ body, method: "POST", path: sessionParts });
    expect({ status: response.status, text: response.text }).toEqual(invalid(message));
  });

  it.each<[unknown, string]>([
    [{ extra: 1 }, unknownField],
    ['{"__proto__":1}', unknownField],
    [{ parts: "nope" }, "parts must be an array."],
    [{ parts: [] }, completedPartsRule],
    [{ parts: [{ etag: "e1", part_number: 1 }] }, completedPartsRule],
    [
      {
        parts: [
          { etag: "e1", part_number: 1, extra: 1 },
          { etag: "e2", part_number: 2 },
        ],
      },
      unknownField,
    ],
    [
      '{"parts":[{"part_number":1,"etag":"e1","__proto__":1},{"part_number":2,"etag":"e2"}]}',
      unknownField,
    ],
    [{ parts: ["bad", "bad"] }, completedPartRule],
    [
      {
        parts: [
          { etag: 1, part_number: 1 },
          { etag: "e2", part_number: 2 },
        ],
      },
      completedPartRule,
    ],
    [
      {
        parts: [
          { etag: "e1", part_number: "1" },
          { etag: "e2", part_number: 2 },
        ],
      },
      completedPartRule,
    ],
    [
      {
        parts: [
          { etag: "e1", part_number: 0 },
          { etag: "e2", part_number: 2 },
        ],
      },
      "Every completed part requires a positive integer part_number.",
    ],
    [
      {
        parts: [
          { etag: "", part_number: 1 },
          { etag: "e2", part_number: 2 },
        ],
      },
      "Every completed part requires a non-empty string etag.",
    ],
  ])("rejects complete upload body %j", async (body, message) => {
    const response = await send({ body, method: "POST", path: sessionComplete });
    expect({ status: response.status, text: response.text }).toEqual(invalid(message));
  });

  it.each(["{", "[]", "null", "5", ""])(
    "rejects unreadable required body %j on create and parts",
    async (body) => {
      const expected = {
        status: 400,
        text: envelope("invalid_request", "The request body must be valid JSON."),
      };
      const createResponse = await send({ body, method: "POST", path: sessionsCollection });
      expect({ status: createResponse.status, text: createResponse.text }).toEqual(expected);
      const partsResponse = await send({ body, method: "POST", path: sessionParts });
      expect({ status: partsResponse.status, text: partsResponse.text }).toEqual(expected);
    },
  );

  it.each(["{", "[]", "null", "5"])(
    "rejects unreadable non-empty body %j on complete",
    async (body) => {
      const response = await send({ body, method: "POST", path: sessionComplete });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "The request body must be valid JSON."),
      });
    },
  );

  it.each([
    ["GET", `${sessionsCollection}/nope`, "session_id"],
    ["DELETE", `${sessionsCollection}/nope`, "session_id"],
    ["POST", `${sessionsCollection}/nope/parts`, "session_id"],
    ["POST", `${sessionsCollection}/nope/complete`, "session_id"],
    ["GET", "/api/v1/assets/nope", "asset_id"],
    ["GET", "/api/v1/assets/nope/download-url", "asset_id"],
    ["GET", "/api/v1/assets/nope/preview-url", "asset_id"],
  ])("rejects a malformed path parameter on %s %s", async (method, path, paramName) => {
    const response = await send({
      body: method === "POST" ? "{" : undefined,
      key: null,
      method,
      path,
    });
    expect({ status: response.status, text: response.text }).toEqual({
      status: 400,
      text: envelope("invalid_request", `${paramName} must be a valid UUID.`),
    });
  });

  it.each<[string, string, unknown]>([
    ["POST", sessionsCollection, validCreate],
    ["DELETE", sessionItem, undefined],
    ["POST", sessionParts, { part_numbers: [1] }],
    ["POST", sessionComplete, undefined],
  ])("requires an idempotency key on %s %s", async (method, path, body) => {
    const response = await send({ body, key: null, method, path });
    expect({ status: response.status, text: response.text }).toEqual({
      status: 400,
      text: envelope(
        "idempotency_key_required",
        "A non-empty Idempotency-Key of at most 200 characters is required.",
      ),
    });
  });

  it.each<[string, string, unknown, number, string, string]>([
    [
      "POST",
      sessionsCollection,
      validCreate,
      413,
      "payload_too_large",
      "image uploads cannot exceed 26214400 bytes",
    ],
    [
      "POST",
      sessionsCollection,
      validCreate,
      415,
      "unsupported_media_type",
      "content_type is not supported",
    ],
    ["GET", sessionItem, undefined, 404, "not_found", "The upload session was not found."],
    [
      "DELETE",
      sessionItem,
      undefined,
      409,
      "invalid_state",
      "A completed upload cannot be aborted.",
    ],
    [
      "POST",
      sessionParts,
      { part_numbers: [1] },
      422,
      "invalid_part_list",
      "The requested parts are not valid for this multipart session.",
    ],
    ["POST", sessionComplete, undefined, 422, "metadata_mismatch", "Metadata mismatch."],
    ["GET", assetItem, undefined, 404, "not_found", "The asset was not found."],
    [
      "GET",
      assetDownload,
      undefined,
      409,
      "invalid_state",
      "Only ready media assets can be accessed.",
    ],
    [
      "GET",
      assetPreview,
      undefined,
      409,
      "invalid_state",
      "Only ready media assets can be accessed.",
    ],
  ])(
    "preserves service error %s %s -> %i %s",
    async (method, path, body, status, code, message) => {
      const error = Effect.fail(new CoreApiError(status, code, message));
      const response = await send({
        body,
        method,
        overrides: {
          abortUploadSession: () => error,
          completeUploadSession: () => error,
          createUploadPartUrls: () => error,
          createUploadSession: () => error,
          getAsset: () => error,
          getAssetDownloadUrl: () => error,
          getAssetPreviewUrl: () => error,
          getUploadSession: () => error,
        },
        path,
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status,
        text: envelope(code, message),
      });
    },
  );
});

describe("Asset operations succeed with contract status codes and headers", () => {
  it("creates an upload session without a JSON content type and forwards Idempotency-Replayed", async () => {
    const calls: unknown[][] = [];
    const response = await send({
      body: validCreate,
      method: "POST",
      overrides: {
        createUploadSession: (env, session, input, key, requestId) => {
          calls.push([env, session, input, key, requestId]);
          return Effect.succeed({
            replayed: true,
            value: { asset: assetSample, upload_session: uploadSessionSample },
          });
        },
      },
      path: sessionsCollection,
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("Idempotency-Replayed")).toBe("true");
    expect(JSON.parse(response.text)).toEqual({
      asset: assetSample,
      upload_session: uploadSessionSample,
    });
    expect(calls).toEqual([[expect.anything(), claims, validCreate, "key-1", "request-1"]]);
  });

  it("reads an upload session, signs part URLs, and reads asset and signed URLs", async () => {
    const getSession = await send({ method: "GET", path: sessionItem });
    expect(getSession.status).toBe(200);
    expect(JSON.parse(getSession.text)).toEqual({
      asset: assetSample,
      upload_session: uploadSessionSample,
      uploaded_parts: [],
    });

    const parts = await send({ body: { part_numbers: [1] }, method: "POST", path: sessionParts });
    expect(parts.status).toBe(200);
    expect(parts.headers.get("Idempotency-Replayed")).toBeNull();
    expect(JSON.parse(parts.text).parts).toHaveLength(1);

    const asset = await send({ method: "GET", path: assetItem });
    expect(asset.status).toBe(200);
    expect(JSON.parse(asset.text)).toEqual(assetSample);

    const download = await send({ method: "GET", path: assetDownload });
    expect(download.status).toBe(200);
    expect(JSON.parse(download.text)).toEqual(signedUrlSample);

    const preview = await send({ method: "GET", path: assetPreview });
    expect(preview.status).toBe(200);
    expect(JSON.parse(preview.text)).toEqual(signedUrlSample);
  });

  it("aborts an upload session with 204 and forwards Idempotency-Replayed", async () => {
    const response = await send({
      method: "DELETE",
      overrides: { abortUploadSession: () => Effect.succeed({ replayed: true }) },
      path: sessionItem,
    });
    expect(response.status).toBe(204);
    expect(response.text).toBe("");
    expect(response.headers.get("Idempotency-Replayed")).toBe("true");
  });

  it.each<[unknown, unknown]>([
    [undefined, {}],
    ["", {}],
    ["   ", {}],
    [{}, {}],
    [
      {
        parts: [
          { etag: "e1", part_number: 1 },
          { etag: "e2", part_number: 2 },
        ],
      },
      {
        parts: [
          { etag: "e1", part_number: 1 },
          { etag: "e2", part_number: 2 },
        ],
      },
    ],
  ])("completes an upload session with 202 for body %j", async (body, expectedInput) => {
    const calls: unknown[][] = [];
    const response = await send({
      body,
      method: "POST",
      overrides: {
        completeUploadSession: (env, session, targetSessionId, input, key, requestId) => {
          calls.push([env, session, targetSessionId, input, key, requestId]);
          return Effect.succeed({
            replayed: true,
            value: { ...assetSample, status: "processing" },
          });
        },
      },
      path: sessionComplete,
    });
    expect(response.status).toBe(202);
    expect(response.headers.get("Idempotency-Replayed")).toBe("true");
    expect(calls).toEqual([
      [expect.anything(), claims, sessionId, expectedInput, "key-1", "request-1"],
    ]);
  });
});

describe("complete upload idempotency fingerprint", () => {
  it("keeps the pre-schema key order so in-flight retries replay instead of conflicting", () => {
    const legacy = JSON.stringify({
      parts: [
        { etag: "e1", part_number: 1 },
        { etag: "e2", part_number: 2 },
      ],
      session_id: sessionId,
    });
    expect(
      completeUploadFingerprint(sessionId, [
        { part_number: 2, etag: "e2" },
        { part_number: 1, etag: "e1" },
      ]),
    ).toBe(legacy);
  });

  it("fingerprints an omitted parts list as empty", () => {
    expect(completeUploadFingerprint(sessionId, undefined)).toBe(
      JSON.stringify({ parts: [], session_id: sessionId }),
    );
  });
});
