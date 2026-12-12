import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { Cause, Effect, Layer, Option } from "effect";
import type { MultipartUpload, ObjectMetadata, ObjectStore } from "@meltiply/storage";
import {
  classifyProviderFailure,
  type ProviderAdapter,
  ProviderAdapterError,
  ProviderRegistry,
} from "@meltiply/providers";
import type { EffectTransactionClient, Queryable } from "@meltiply/database";
import {
  analyticsTerminalAgeSeconds,
  COMMUNITY_LIMITS,
  mediaUploadMaximum,
} from "@meltiply/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type * as Domain from "@meltiply/domain";

vi.mock("@meltiply/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof Domain>()),
  COMMUNITY_LIMITS: {
    max_distributions: 30,
    max_platforms: 2,
    max_storage_bytes: 1024 * 1024 * 1024,
    max_uploads: 10,
  },
}));

import { createApiApp } from "../../api/src/app";
import { createCoreApiService } from "../../api/src/core-service";
import type { ApiRuntimeEnv } from "../../api/src/bindings";
import { processAssetMediaMessage } from "../src/asset-workflow-runtime";
import { createAssetJobProcessor, type AssetJobProcessor } from "../src/assets";
import { systemPoolFor, withSystemTransactionEffect } from "../src/database";
import {
  enqueueDueDistributions,
  processDistributionMessage,
  sweepDueDistributions,
} from "../src/distribution";
import {
  maximumProviderPollAttempts,
  maximumReconciliationAttempts,
  providerPollIntervalSeconds,
} from "../src/due-work";
import type { AutomationEnv } from "../src/env";
import {
  PublishQueueResolverLive,
  createQueuePublisherLive,
  RetryableJobError,
} from "../src/effect/index";
import { relayOutbox, type OutboxRelayResult } from "../src/outbox";
import { tokenCipherFor } from "../src/provider-credentials";
import { processProviderSyncMessage, sweepDueProviderJobs } from "../src/provider-sync";
import { processReplyMessage } from "../src/replies";
import { reconcileDueUsageEffect } from "../src/usage";
import type { OutboxMessage } from "../src/messages";
import { NativeProcessorError, processorJobUrlsEffect } from "../src/native-processor";
import type {
  MediaProcessorRpcOutcome,
  NativeProcessorJob,
  NativeProcessorSuccess,
} from "../src/native-processor";
import { runSystemTransaction } from "./system-transaction";
import { fakeMediaProcessor, integrationJobLayer } from "./integration-doubles";
import { fakeQueue } from "./test-doubles";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) {
  throw new Error("MELTIPLY_DATABASE_TEST_URL is required for PostgreSQL integration suites");
}
function assetJobProcessor(env: AutomationEnv, storage: ObjectStore): AssetJobProcessor {
  const deletion = createAssetJobProcessor(env, storage);
  return {
    process: (message) =>
      message.topic === "asset.deletion.requested"
        ? deletion.process(message)
        : processAssetMediaMessage(env, storage, message),
    runMaintenance: deletion.runMaintenance,
  };
}

const describeIntegration = describe;
const organizationId = "20000000-0000-4000-8000-000000000001";
const userId = "10000000-0000-4000-8000-000000000001";
const seededAlphaProfileId = "a0000000-0000-4000-8000-000000000001";
const seededAlphaAssetId = "40000000-0000-4000-8000-000000000001";
const seededYouTubeAccountId = "50000000-0000-4000-8000-000000000001";
const currentUsagePeriod = new Date().toISOString().slice(0, 7);
const storageLimit = COMMUNITY_LIMITS.max_storage_bytes;
if (storageLimit === null) {
  throw new Error("Storage boundary scenarios require a bounded test policy.");
}
let currentUsageBefore:
  | {
      api_calls: string;
      distributions: string;
      storage_bytes: string;
      uploads: string;
    }
  | undefined;

let baselineDistributionIds: string[] = [];
let baselineOutboxIds: string[] = [];

const send = vi.fn(async () => ({
  metadata: { metrics: { backlogBytes: 0, backlogCount: 0 } },
}));
const youtubePublishSend = vi.fn(async (..._arguments: unknown[]) => ({
  metadata: { metrics: { backlogBytes: 0, backlogCount: 0 } },
}));
const notificationsSend = vi.fn(async (..._arguments: unknown[]) => ({
  metadata: { metrics: { backlogBytes: 0, backlogCount: 0 } },
}));
const env = {
  ASSET_PROCESSING_QUEUE: fakeQueue({ sendBatch: send }),
  DB_SYSTEM: {
    connectionString: integrationDatabaseUrl(process.env.MELTIPLY_DATABASE_TEST_URL, "system"),
  } as Hyperdrive,
  ENVIRONMENT: "test",
  NOTIFICATIONS_QUEUE: fakeQueue({ sendBatch: notificationsSend }),
  RECURRING_COMMENTS_ENABLED: "true",
  VERSION: "1.0.0-target.0",
  YOUTUBE_PUBLISH_QUEUE: fakeQueue({ sendBatch: youtubePublishSend }),
} satisfies AutomationEnv;

function runRelay(relayEnv: AutomationEnv, batchSize?: number): Promise<OutboxRelayResult> {
  return runSystemTransaction(relayEnv, async (client) => {
    await client.query(
      "SELECT id FROM outbox_events WHERE id = ANY($1::uuid[]) FOR UPDATE SKIP LOCKED",
      [baselineOutboxIds],
    );
    return Effect.runPromise(
      Effect.provide(
        relayOutbox(relayEnv, batchSize),
        Layer.mergeAll(createQueuePublisherLive(relayEnv), PublishQueueResolverLive),
      ),
    );
  });
}

async function enqueueFixtureDistributions(limit?: number): Promise<number> {
  const client = await systemPoolFor(env).connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT id FROM distributions
       WHERE id = ANY($1::uuid[])
       FOR UPDATE SKIP LOCKED`,
      [baselineDistributionIds],
    );
    return await Effect.runPromise(enqueueDueDistributions(env, limit));
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

const apiEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  DB_AUTHENTICATED: { connectionString } as Hyperdrive,
  DB_SYSTEM: env.DB_SYSTEM,
  ENVIRONMENT: "test",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;

const alphaIdentity = {
  email: "alpha@meltiply.local",
  name: "Alpha Creator",
  subject: "auth_user_local_alpha",
};

const bearerAuthorization = "Bearer test-only.jwt";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

interface ObjectStoreHarness {
  bodies: Map<string, Uint8Array>;
  copyProbe: {
    current: null | ((copy: { destination: string; source: string }) => Promise<void>);
  };
  copies: Array<{ destination: string; source: string }>;
  deletes: string[];
  failKeys: Set<string>;
  multipartAborts: string[];
  oneShot: Set<string>;
  put: (key: string, body: Uint8Array, contentType?: string) => void;
  storage: ObjectStore;
  types: Map<string, string>;
}

function objectStoreHarness(): ObjectStoreHarness {
  const bodies = new Map<string, Uint8Array>();
  const types = new Map<string, string>();
  const failKeys = new Set<string>();
  const oneShot = new Set<string>();
  const deletes: string[] = [];
  const copies: Array<{ destination: string; source: string }> = [];
  const multipartAborts: string[] = [];
  let generation = 0;

  const check = (key: string) => {
    if (oneShot.has(key)) {
      oneShot.delete(key);
      throw new Error("injected storage fault");
    }
    if (failKeys.has(key)) {
      throw new Error("injected storage fault");
    }
  };

  const metadataFor = async (key: string): Promise<ObjectMetadata | null> => {
    const body = bodies.get(key);
    if (!body) return null;
    const digest = await sha256Hex(body);
    return {
      contentType: types.get(key) ?? null,
      etag: digest.slice(0, 32),
      key,
      sha256: digest,
      size: body.byteLength,
      uploadedAt: new Date(),
      version: String(generation),
    };
  };

  const multipart = (uploadId: string): MultipartUpload => ({
    abort: vi.fn(async () => {
      multipartAborts.push(uploadId);
    }),
    complete: vi.fn(),
    uploadId,
    uploadPart: vi.fn(),
  });

  const storage: ObjectStore = {
    copyObject: vi.fn(async (sourceKey, destinationKey, options = {}) => {
      check(sourceKey);
      check(destinationKey);
      const source = bodies.get(sourceKey);
      if (!source) return null;
      if (options.ifSourceEtagMatches) {
        const etag = (await sha256Hex(source)).slice(0, 32);
        if (etag !== options.ifSourceEtagMatches) return null;
      }
      if (options.ifDestinationAbsent && bodies.has(destinationKey)) {
        return null;
      }
      await copyProbe.current?.({
        destination: destinationKey,
        source: sourceKey,
      });
      const body = new Uint8Array(source);
      bodies.set(destinationKey, body);
      types.set(
        destinationKey,
        options.contentType ?? types.get(sourceKey) ?? "application/octet-stream",
      );
      generation += 1;
      copies.push({ destination: destinationKey, source: sourceKey });
      return metadataFor(destinationKey);
    }),
    createMultipartUpload: vi.fn(async () => multipart("created")),
    delete: vi.fn(async (key) => {
      check(key);
      deletes.push(key);
      bodies.delete(key);
      types.delete(key);
    }),
    head: vi.fn(async (key) => {
      check(key);
      return metadataFor(key);
    }),
    readPrefix: vi.fn(async (key, maximumBytes) => {
      check(key);
      const body = bodies.get(key);
      return body ? body.slice(0, maximumBytes) : null;
    }),
    readRange: vi.fn(async (key, offset, maximumBytes) => {
      check(key);
      const body = bodies.get(key);
      return body ? body.slice(offset, offset + maximumBytes) : null;
    }),
    resumeMultipartUpload: vi.fn((_key, uploadId) => multipart(uploadId)),
  };

  const put = (key: string, body: Uint8Array, contentType = "image/png") => {
    bodies.set(key, body);
    types.set(key, contentType);
  };
  const copyProbe = {
    current: null as null | ((copy: { destination: string; source: string }) => Promise<void>),
  };
  return {
    bodies,
    copyProbe,
    copies,
    deletes,
    failKeys,
    multipartAborts,
    oneShot,
    put,
    storage,
    types,
  };
}

interface MediaProcessorHarness {
  calls: Array<{
    deadlineSeconds: number | null;
    expectedSize: number;
    inputKey: string;
    jobId: string;
    maximumOutputBytes: number;
    outputGrantDeadlineMs: number | null;
    outputKey: string;
  }>;
  conflicts: string[];
  namespace: AutomationEnv["MEDIA_PROCESSOR"];
  scripted: ScriptedOutcome[];
  stub: {
    process: (job: NativeProcessorJob) => Promise<MediaProcessorRpcOutcome>;
  };
}

async function sha256Hex(body: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", body.slice().buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const imageReservationCeiling = mediaUploadMaximum("image/png");
if (imageReservationCeiling === null) {
  throw new Error("Processing fixtures require the supported PNG upload policy.");
}

type ScriptedOutcome =
  | { kind: "misreport_checksum" }
  | { kind: "misreport_size" }
  | { kind: "optimized" }
  | { kind: "original_compatible" }
  | {
      error: { code: string; message: string; retryable: boolean };
      kind: "failure";
    };

function engineRenditionBytes(width: number, height: number, sourceSha256: string): Uint8Array {
  const output = new Uint8Array(44);
  output.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const view = new DataView(output.buffer);
  view.setUint32(4, width);
  view.setUint32(8, height);
  const digest = new TextEncoder().encode(sourceSha256.slice(0, 32));
  output.set(digest, 12);
  return output;
}

function grantDeadlineMsFromUrl(url: string): number | null {
  const params = new URL(url).searchParams;
  const stamped = params.get("X-Amz-Date");
  const expires = params.get("X-Amz-Expires");
  if (!stamped || !expires) return null;
  const iso = `${stamped.slice(0, 4)}-${stamped.slice(4, 6)}-${stamped.slice(
    6,
    8,
  )}T${stamped.slice(9, 11)}:${stamped.slice(11, 13)}:${stamped.slice(13, 15)}Z`;
  const parsed = Number(expires);
  return Number.isFinite(parsed) ? Date.parse(iso) + parsed * 1_000 : null;
}

function mediaProcessorNamespace(harness: ObjectStoreHarness): MediaProcessorHarness {
  const calls: MediaProcessorHarness["calls"] = [];
  const conflicts: string[] = [];
  const verdictsByJob = new Map<string, NativeProcessorSuccess>();
  const scripted: ScriptedOutcome[] = [];

  const keyFromUrl = (url: string): string => {
    const pathname = new URL(url).pathname;
    const slash = pathname.indexOf("/", 1);
    return decodeURIComponent(pathname.slice(slash + 1));
  };

  const stub = {
    async process(job: NativeProcessorJob): Promise<MediaProcessorRpcOutcome> {
      const recorded = verdictsByJob.get(job.job_id);
      const distrusted = recorded?.result === "optimized" && recorded.output ? recorded : undefined;
      if (recorded && !distrusted) {
        return { ok: true, result: { ...recorded, replayed: true } };
      }
      const inputKey = keyFromUrl(job.input_url);
      const outputKey = keyFromUrl(job.output_url);
      calls.push({
        deadlineSeconds: job.deadline_seconds ?? null,
        expectedSize: job.expected_size,
        inputKey,
        jobId: job.job_id,
        maximumOutputBytes: job.maximum_output_bytes,
        outputGrantDeadlineMs: grantDeadlineMsFromUrl(job.output_url),
        outputKey,
      });

      const input = harness.bodies.get(inputKey);
      if (!input) {
        return {
          error: {
            code: "input_missing",
            message: "The input object could not be read.",
            retryable: true,
          },
          ok: false,
        };
      }
      const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
      const isPng =
        input.byteLength >= 24 &&
        pngSignature.every((byte, index) => input[index] === byte) &&
        input[12] === 73 &&
        input[13] === 72 &&
        input[14] === 68 &&
        input[15] === 82;
      if (!isPng) {
        return {
          error: {
            code: "corrupt_media",
            message: "The uploaded file could not be decoded as image/png.",
            retryable: false,
          },
          ok: false,
        };
      }
      const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
      const width = view.getUint32(16);
      const height = view.getUint32(20);
      const inputSha256 = await sha256Hex(input);
      const durationSeconds = job.profile.kind === "video" ? input.byteLength / 10 : null;
      const directive = scripted.shift() ?? { kind: "optimized" as const };
      const media = {
        animated: false,
        content_type: "image/jpeg",
        duration_seconds: durationSeconds,
        frame_count: 1,
        has_audio: false,
        height,
        width,
      };
      const engine = {
        duration_ms: 12,
        ffmpeg: "double-1.0",
        vips: "double-1.0",
      };
      const inputFacts = { bytes: input.byteLength, sha256: inputSha256 };

      if (directive.kind === "failure") {
        return { error: directive.error, ok: false };
      }
      if (directive.kind === "original_compatible") {
        const result = {
          engine,
          input: inputFacts,
          job_id: job.job_id,
          media: { ...media, content_type: job.declared_content_type },
          output: null,
          result: "original_compatible" as const,
          status: "succeeded" as const,
        };
        verdictsByJob.set(job.job_id, result);
        return { ok: true, result };
      }

      const produced = engineRenditionBytes(width, height, inputSha256);
      const producedSha256 = await sha256Hex(produced);
      if (harness.bodies.has(outputKey)) {
        conflicts.push(outputKey);
        if (distrusted && producedSha256 === distrusted.output!.sha256) {
          return {
            ok: true,
            result: { ...distrusted, replayed: true },
          };
        }
        return {
          error: {
            code: "output_exists",
            message: "The rendition object already exists.",
            retryable: false,
          },
          ok: false,
        };
      }

      harness.put(outputKey, produced, "image/jpeg");
      const output = {
        bytes: directive.kind === "misreport_size" ? produced.byteLength + 1 : produced.byteLength,
        content_type: "image/jpeg",
        etag: producedSha256.slice(0, 32),
        sha256: directive.kind === "misreport_checksum" ? "f".repeat(64) : producedSha256,
      };
      const result = {
        engine,
        input: inputFacts,
        job_id: job.job_id,
        media,
        output,
        result: "optimized" as const,
        status: "succeeded" as const,
      };
      verdictsByJob.set(job.job_id, result);
      return { ok: true, result };
    },
  };

  const baseNamespace = fakeMediaProcessor(stub.process);
  const namespace: NonNullable<AutomationEnv["MEDIA_PROCESSOR"]> = {
    get: vi.fn((id: DurableObjectId) => baseNamespace.get(id)),
    idFromName: vi.fn((name: string) => baseNamespace.idFromName(name)),
  };

  return { calls, conflicts, namespace, scripted, stub };
}

function processorEnv(processor: MediaProcessorHarness): AutomationEnv {
  return {
    ...env,
    MEDIA_PROCESSOR: processor.namespace,
    R2_ACCESS_KEY_ID: "test-r2-access-key",
    R2_ACCOUNT_ID: "test-account",
    R2_BUCKET_NAME: "meltiply-test-assets",
    R2_SECRET_ACCESS_KEY: "test-r2-secret-access-key",
  };
}

async function stagedUploadFixture(options: {
  assetId: string;
  assetType?: "image" | "video";
  body?: Uint8Array;
  contentType?: string;
  fileSize?: number;
  harness: ObjectStoreHarness;
  title: string;
}) {
  const {
    assetId,
    assetType = "image",
    body = png(320, 240),
    contentType = "image/png",
    fileSize,
    harness,
    title,
  } = options;
  const sessionId = `d5000000-0000-4000-8000-${assetId.slice(24)}`;
  const stagingKey = `staging/${organizationId}/${assetId}/${sessionId}/upload.bin`;
  harness.put(stagingKey, body, contentType);
  const metadata = await harness.storage.head(stagingKey);
  if (!metadata) throw new Error("staging fixture write failed");
  await runSystemTransaction(env, async (client) => {
    await client.query(
      `INSERT INTO assets
         (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
          file_size, mime_type, status, source_etag, source_sha256,
          finalized_at)
       VALUES ($1, $2, $4, $3, $5, $6, $7, $8, 'processing', $9, $10, now())`,
      [
        assetId,
        organizationId,
        userId,
        seededAlphaProfileId,
        assetType,
        title,
        fileSize ?? body.byteLength,
        contentType,
        metadata.etag,
        metadata.sha256 ?? null,
      ],
    );
    await client.query(
      `INSERT INTO asset_objects
         (org_id, asset_id, brand_profile_id, kind, r2_key, bytes, etag,
          version, sha256, content_type, status, write_hold_until)
       VALUES ($1, $2, $3, 'staging', $4, $5, $6, $7, $8, $9, 'ready',
               now() + interval '1 hour')`,
      [
        organizationId,
        assetId,
        seededAlphaProfileId,
        stagingKey,
        metadata.size,
        metadata.etag,
        metadata.version ?? null,
        metadata.sha256 ?? null,
        contentType,
      ],
    );
    await client.query(
      `INSERT INTO usage_records (org_id, period, uploads, storage_bytes)
       VALUES ($1, $2, 1, $3)
       ON CONFLICT (org_id, period) DO UPDATE
         SET uploads = usage_records.uploads + 1,
             storage_bytes = usage_records.storage_bytes + EXCLUDED.storage_bytes,
             updated_at = now()`,
      [organizationId, currentUsagePeriod, metadata.size],
    );
  });
  return { body, metadata, stagingKey };
}

interface InventoryRow extends Record<string, unknown> {
  asset_id: string;
  bytes: string | null;
  content_type: string | null;
  duration_sec: string | null;
  etag: string | null;
  height: number | null;
  width: number | null;
  id: string;
  kind: string;
  profile: string | null;
  r2_key: string;
  reserved_bytes: string | null;
  sha256: string | null;
  status: string;
  write_hold_until: Date | null;
}

async function assetInventory(assetId: string): Promise<InventoryRow[]> {
  return runSystemTransaction(env, async (client) => {
    const result = await client.query<InventoryRow>(
      `SELECT id, asset_id, kind, profile, r2_key,
              bytes::text, reserved_bytes::text, etag, sha256, content_type,
              status, write_hold_until, width, height, duration_sec::text
       FROM asset_objects
       WHERE asset_id = $1
       ORDER BY r2_key`,
      [assetId],
    );
    return result.rows;
  });
}

interface RenditionRow extends Record<string, unknown> {
  failure_code: string | null;
  object_id: string | null;
  profile: string;
  status: string;
}

async function assetRenditions(assetId: string): Promise<RenditionRow[]> {
  return runSystemTransaction(env, async (client) => {
    const result = await client.query<RenditionRow>(
      `SELECT profile, status, object_id, failure_code
       FROM asset_renditions
       WHERE asset_id = $1
       ORDER BY profile`,
      [assetId],
    );
    return result.rows;
  });
}

async function chargedObjectBytes(orgId: string): Promise<bigint> {
  return runSystemTransaction(env, async (client) => {
    const result = await client.query<{ charged: string }>(
      `SELECT (COALESCE(SUM(GREATEST(COALESCE(object.bytes, 0),
                                       COALESCE(object.reserved_bytes, 0))), 0)
              + COALESCE((
                  SELECT SUM(reservation.bytes)
                  FROM asset_quota_reservations AS reservation
                  WHERE reservation.org_id = $1
                    AND reservation.state = 'reserved'
                ), 0))::text AS charged
       FROM asset_objects AS object
       WHERE object.org_id = $1
         AND object.status <> 'deleted'`,
      [orgId],
    );
    return BigInt(result.rows[0]?.charged ?? "0");
  });
}

async function pendingUploadFixture(options: {
  assetId: string;
  bytes: number;
  title: string;
}): Promise<number> {
  const { assetId, bytes, title } = options;
  const sessionId = `d6000000-0000-4000-8000-${assetId.slice(24)}`;
  await runSystemTransaction(env, async (client) => {
    await client.query(
      `INSERT INTO assets
         (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
          status)
       VALUES ($1, $2, $3, $4, 'image', $5, 'pending_upload')`,
      [assetId, organizationId, seededAlphaProfileId, userId, title],
    );
    await client.query(
      `INSERT INTO asset_upload_sessions
         (id, org_id, asset_id, uploaded_by, strategy, status, content_type,
          file_size, object_key, expires_at)
       VALUES ($1, $2, $3, $4, 'single', 'uploading', 'image/png', $5, $6,
               now() + interval '1 hour')`,
      [
        sessionId,
        organizationId,
        assetId,
        userId,
        bytes,
        `staging/${organizationId}/${assetId}/${sessionId}/upload.bin`,
      ],
    );
    await client.query(
      `INSERT INTO asset_objects
         (org_id, asset_id, brand_profile_id, kind, r2_key, content_type,
          status)
       VALUES ($1, $2, $3, 'staging', $4, 'image/png', 'writing')`,
      [
        organizationId,
        assetId,
        seededAlphaProfileId,
        `staging/${organizationId}/${assetId}/${sessionId}/upload.bin`,
      ],
    );
    await client.query(
      `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
       VALUES ($1, $2, $3)`,
      [sessionId, organizationId, bytes],
    );
  });
  return bytes;
}

async function processingState(
  assetId: string,
  eventId: string,
): Promise<
  | {
      attempt_count: number;
      event_outcome: string;
      failure_code: string | null;
      height: number | null;
      orphan_armed: boolean;
      status: string;
      width: number | null;
    }
  | undefined
> {
  return runSystemTransaction(env, async (client) => {
    const result = await client.query<{
      attempt_count: number;
      event_outcome: string;
      failure_code: string | null;
      height: number | null;
      orphan_armed: boolean;
      status: string;
      width: number | null;
    }>(
      `SELECT asset.status, asset.width, asset.height, asset.failure_code,
              (asset.orphaned_at IS NOT NULL
               AND asset.orphan_delete_after IS NOT NULL) AS orphan_armed,
              event.outcome AS event_outcome, event.attempt_count
       FROM assets AS asset
       JOIN async_job_events AS event ON event.aggregate_id = asset.id
       WHERE asset.id = $1 AND event.event_key = $2`,
      [assetId, `outbox:${eventId}`],
    );
    return result.rows[0];
  });
}

function outboxMessage(eventId: string, aggregateId: string, topic = "asset.processing.requested") {
  return {
    aggregate_id: aggregateId,
    event_id: eventId,
    organization_id: organizationId,
    payload: { asset_id: aggregateId },
    topic,
    type: "outbox.event" as const,
    version: 1 as const,
  };
}

function postIdForDistribution(distributionId: string): string {
  return `4da00000-0000-4000-8000-${distributionId.slice(24)}`;
}

async function seedDistributionPost(
  client: Queryable,
  options: {
    postId: string;
    orgId?: string;
    brandProfileId?: string;
    title?: string;
    defaultText?: string;
    assetIds?: readonly string[];
    target?: {
      platformAccountId: string;
      titleOverride?: string;
      descriptionOverride?: string;
      hashtags?: readonly string[];
      attachmentIds?: readonly string[];
    };
  },
): Promise<void> {
  const orgId = options.orgId ?? organizationId;
  const brandProfileId = options.brandProfileId ?? seededAlphaProfileId;
  const assetIds = options.assetIds ?? [seededAlphaAssetId];
  await client.query(
    `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
     VALUES ($1, $2, $3, $4, $5, 'active')
     ON CONFLICT (id) DO UPDATE
       SET title = EXCLUDED.title,
           default_text = EXCLUDED.default_text,
           updated_at = now()`,
    [
      options.postId,
      orgId,
      brandProfileId,
      options.title ?? "Automation fixture post",
      options.defaultText ?? "",
    ],
  );
  await client.query(
    `INSERT INTO post_attachments
       (post_id, asset_id, org_id, brand_profile_id, position)
     SELECT $1, item.asset_id, $2, $3, (item.ordinality - 1)::int
     FROM unnest($4::uuid[]) WITH ORDINALITY AS item(asset_id, ordinality)
     ON CONFLICT (post_id, asset_id) DO NOTHING`,
    [options.postId, orgId, brandProfileId, [...assetIds]],
  );
  if (options.target !== undefined) {
    await client.query(
      `INSERT INTO post_targets
         (post_id, platform_account_id, org_id, brand_profile_id,
          title_override, description_override, hashtags, attachment_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::uuid[])
       ON CONFLICT (post_id, platform_account_id) DO UPDATE
         SET title_override = EXCLUDED.title_override,
             description_override = EXCLUDED.description_override,
             hashtags = EXCLUDED.hashtags,
             attachment_ids = EXCLUDED.attachment_ids,
             updated_at = now()`,
      [
        options.postId,
        options.target.platformAccountId,
        orgId,
        brandProfileId,
        options.target.titleOverride ?? null,
        options.target.descriptionOverride ?? null,
        options.target.hashtags ?? null,
        options.target.attachmentIds ?? null,
      ],
    );
  }
}

const automationDistributionFixtureIds = [
  "93000000-0000-4000-8000-000000000001",
  "93000000-0000-4000-8000-000000000002",
  "93000000-0000-4000-8000-000000000003",
  "93000000-0000-4000-8000-000000000004",
  "93000000-0000-4000-8000-000000000005",
  "93000000-0000-4000-8000-000000000006",
  "93000000-0000-4000-8000-000000000007",
  "93000000-0000-4000-8000-000000000008",
  "93000000-0000-4000-8000-000000000009",
  "93000000-0000-4000-8000-000000000010",
  "93000000-0000-4000-8000-000000000011",
  "93000000-0000-4000-8000-000000000031",
  "93000000-0000-4000-8000-000000000032",
  "93000000-0000-4000-8000-000000000033",
  "93000000-0000-4000-8000-000000000034",
  "93000000-0000-4000-8000-000000000035",
  "93000000-0000-4000-8000-000000000036",
  "93000000-0000-4000-8000-000000000037",
  "93000000-0000-4000-8000-000000000038",
  "93000000-0000-4000-8000-000000000051",
  "93000000-0000-4000-8000-000000000052",
  "93000000-0000-4000-8000-000000000053",
  "93000000-0000-4000-8000-000000000054",
  "93000000-0000-4000-8000-000000000061",
  "93000000-0000-4000-8000-000000000062",
  "93000000-0000-4000-8000-000000000063",
  "93000000-0000-4000-8000-000000000064",
  "93000000-0000-4000-8000-000000000065",
];

const automationFixturePostIds = [
  ...automationDistributionFixtureIds,
  "93000000-0000-4000-8000-000000000091",
  "93000000-0000-4000-8000-000000000148",
  "93000000-0000-4000-8000-000000000149",
].map(postIdForDistribution);

const automationOutboxAggregateIds = [
  ...automationDistributionFixtureIds,
  "93000000-0000-4000-8000-000000000071",
  "93000000-0000-4000-8000-000000000072",
  "93000000-0000-4000-8000-000000000073",
  "93000000-0000-4000-8000-000000000074",
  "93000000-0000-4000-8000-000000000075",
  "93000000-0000-4000-8000-000000000076",
  "93000000-0000-4000-8000-000000000077",
  "93000000-0000-4000-8000-000000000078",
  "93000000-0000-4000-8000-000000000079",
  "93000000-0000-4000-8000-000000000080",
  "93000000-0000-4000-8000-000000000081",
  "93000000-0000-4000-8000-000000000082",
  "93000000-0000-4000-8000-000000000083",
  "93000000-0000-4000-8000-000000000084",
  "93000000-0000-4000-8000-000000000085",
  "93000000-0000-4000-8000-000000000086",
  "93000000-0000-4000-8000-000000000087",
  "93000000-0000-4000-8000-000000000088",
];

const automationFixtureAggregateFamilies = [
  "92000000",
  "93000000",
  "94000000",
  "95000000",
  "96000000",
  "97000000",
  "b7000000",
  "b8000000",
].map((family) => `${family}-%`);

async function currentStorageBytes(): Promise<bigint> {
  return runSystemTransaction(env, async (client) => {
    const result = await client.query<{ storage_bytes: string }>(
      `SELECT storage_bytes::text
       FROM usage_records
       WHERE org_id = $1 AND period = to_char(now(), 'YYYY-MM')`,
      [organizationId],
    );
    return BigInt(result.rows[0]!.storage_bytes);
  });
}

async function deletionState(assetId: string, eventId: string) {
  return runSystemTransaction(env, async (client) => {
    const asset = await client.query<{
      event_outcome: string;
      status: string;
      storage_bytes: string;
    }>(
      `SELECT asset.status,
              event.outcome AS event_outcome, usage.storage_bytes::text
       FROM assets AS asset
       JOIN async_job_events AS event ON event.aggregate_id = asset.id
       JOIN usage_records AS usage
         ON usage.org_id = asset.org_id
        AND usage.period = to_char(now(), 'YYYY-MM')
       WHERE asset.id = $1 AND event.event_key = $2`,
      [assetId, `outbox:${eventId}`],
    );
    const objects = await client.query<{
      bytes: string | null;
      kind: string;
      r2_key: string;
      status: string;
    }>(
      `SELECT kind, r2_key, status, bytes::text
       FROM asset_objects
       WHERE asset_id = $1
       ORDER BY r2_key`,
      [assetId],
    );
    return { ...asset.rows[0], objects: objects.rows };
  });
}

function youtubeRegistry(
  publish: NonNullable<ProviderAdapter["publish"]>,
  cancelPublication?: ProviderAdapter["cancelPublication"],
  lookupPublication: NonNullable<ProviderAdapter["lookupPublication"]> = async () => ({
    state: "not_found",
  }),
  retryPolicy: ProviderAdapter["retryPolicy"] = {
    baseDelaySeconds: 15,
    maxAttempts: 5,
    maxDelaySeconds: 300,
  },
): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register("youtube", {
    capability: {
      accepted_mime_types: ["image/png"],
      analytics: false,
      asset_types: ["image"],
      comments: false,
      connect_available: false,
      max_caption_length: 500,
      max_file_size: 25 * 1024 * 1024,
      max_media_count: 1,
      min_media_count: 1,
      multi_asset_types: [],
      max_hashtags: 5,
      max_video_duration_sec: null,
      notes: [],
      platform: "youtube",
      publish: true,
      reply: false,
    },
    lookupPublication,
    publish,
    ...(cancelPublication ? { cancelPublication } : {}),
    retryPolicy,
    transferModes: ["remote_ingest"],
  });
  return registry;
}

function youtubeReplyRegistry(
  reply: NonNullable<ProviderAdapter["reply"]>,
  lookupPublication: NonNullable<ProviderAdapter["lookupPublication"]> = async () => ({
    state: "not_found",
  }),
): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register("youtube", {
    capability: {
      accepted_mime_types: [],
      analytics: false,
      asset_types: [],
      comments: false,
      connect_available: false,
      max_caption_length: 500,
      max_file_size: null,
      max_media_count: null,
      min_media_count: 0,
      multi_asset_types: [],
      max_hashtags: null,
      max_video_duration_sec: null,
      notes: [],
      platform: "youtube",
      publish: false,
      reply: true,
    },
    lookupPublication,
    reply,
    retryPolicy: {
      baseDelaySeconds: 15,
      maxAttempts: 5,
      maxDelaySeconds: 300,
    },
    transferModes: [],
  });
  return registry;
}

function youtubeSyncRegistry(
  listAnalytics: NonNullable<ProviderAdapter["listAnalytics"]>,
  listComments: NonNullable<ProviderAdapter["listComments"]>,
  refreshAccessToken: NonNullable<ProviderAdapter["refreshAccessToken"]>,
): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register("youtube", {
    capability: {
      accepted_mime_types: [],
      analytics: true,
      asset_types: [],
      comments: true,
      connect_available: false,
      max_caption_length: 500,
      max_file_size: null,
      max_media_count: null,
      min_media_count: 0,
      multi_asset_types: [],
      max_hashtags: null,
      max_video_duration_sec: null,
      notes: [],
      platform: "youtube",
      publish: false,
      reply: false,
    },
    listAnalytics,
    listComments,
    refreshAccessToken,
    retryPolicy: {
      baseDelaySeconds: 15,
      maxAttempts: 5,
      maxDelaySeconds: 300,
    },
    transferModes: [],
  });
  return registry;
}

describeIntegration("Automation jobs with PostgreSQL", () => {
  beforeAll(async () => {
    await runSystemTransaction(env, async (client) => {
      const baseline = await client.query<{ id: string }>(
        `SELECT id FROM distributions
         WHERE status NOT IN ('published', 'cancelled')`,
      );
      baselineDistributionIds = baseline.rows.map((row) => row.id);
      const outbox = await client.query<{ id: string }>("SELECT id FROM outbox_events");
      baselineOutboxIds = outbox.rows.map((row) => row.id);
      const usage = await client.query<{
        api_calls: string;
        distributions: string;
        storage_bytes: string;
        uploads: string;
      }>(
        `SELECT api_calls::text, distributions::text,
                storage_bytes::text, uploads::text
         FROM usage_records
         WHERE org_id = $1 AND period = $2`,
        [organizationId, currentUsagePeriod],
      );
      currentUsageBefore = usage.rows[0];
    });
  });

  beforeEach(async () => {
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM outbox_events
         WHERE state IN ('pending', 'failed', 'leased')
           AND NOT (id = ANY($1::uuid[]))`,
        [baselineOutboxIds],
      );
      await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
        automationDistributionFixtureIds,
      ]);
      await client.query("DELETE FROM rate_limit_budgets");
    });
  });

  afterAll(async () => {
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM outbox_events
         WHERE dedupe_key LIKE 'automation-integration-%'
            OR dedupe_key LIKE 'comment-reply-reconcile:%'
            OR aggregate_id = ANY($1::uuid[])
            OR aggregate_id::text LIKE ANY($2::text[])`,
        [automationOutboxAggregateIds, automationFixtureAggregateFamilies],
      );
      await client.query(
        `DELETE FROM async_job_events
         WHERE event_key LIKE 'outbox:automation-integration-%'
            OR event_key LIKE 'r2:%automation-integration%'
            OR aggregate_id = ANY($1::uuid[])
            OR aggregate_id::text LIKE ANY($2::text[])`,
        [automationOutboxAggregateIds, automationFixtureAggregateFamilies],
      );
      await client.query(
        `DELETE FROM provider_operations
         WHERE comment_id = '80000000-0000-4000-8000-000000000001'`,
      );
      await client.query(
        `DELETE FROM comments
         WHERE distribution_id = '60000000-0000-4000-8000-000000000001'
           AND platform_comment_id LIKE 'automation-sync-%'`,
      );
      await client.query(
        `DELETE FROM analytics_snapshots
         WHERE distribution_id = '60000000-0000-4000-8000-000000000001'
           AND snapshot_at = '2026-07-19T12:00:00Z'`,
      );
      await client.query("DELETE FROM rate_limit_budgets");
      await client.query(
        `UPDATE comments
         SET reply_text = NULL, reply_status = 'none', reply_error = NULL,
             replied = false, reply_attempted_at = NULL,
             reply_provider_operation_id = NULL,
             reply_provider_post_id = NULL, reply_attempt_count = 0,
             reply_reconciliation_attempt_count = 0,
             reply_lease_expires_at = NULL, updated_at = now()
         WHERE id = '80000000-0000-4000-8000-000000000001'`,
      );
      await client.query("DELETE FROM assets WHERE title LIKE 'Automation integration %'");
      await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
        automationDistributionFixtureIds,
      ]);
      await client.query("DELETE FROM posts WHERE id = ANY($1::uuid[])", [
        automationFixturePostIds,
      ]);
      if (currentUsageBefore) {
        await client.query(
          `UPDATE usage_records
           SET uploads = $3, distributions = $4, api_calls = $5,
               storage_bytes = $6, updated_at = now()
           WHERE org_id = $1 AND period = $2`,
          [
            organizationId,
            currentUsagePeriod,
            currentUsageBefore.uploads,
            currentUsageBefore.distributions,
            currentUsageBefore.api_calls,
            currentUsageBefore.storage_bytes,
          ],
        );
      }
      await client.query(
        `UPDATE distributions
         SET analytics_cursor = NULL, analytics_last_synced_at = NULL,
             analytics_next_sync_at = NULL,
             analytics_lease_expires_at = NULL,
             analytics_sync_event_id = NULL, analytics_attempt_count = 0,
             analytics_last_error = NULL,
             comments_cursor = NULL, comments_last_synced_at = NULL,
             comments_next_sync_at = NULL,
             comments_lease_expires_at = NULL,
             comments_sync_event_id = NULL, comments_attempt_count = 0,
             comments_last_error = NULL, updated_at = now()
         WHERE id = '60000000-0000-4000-8000-000000000001'`,
      );
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'local-only-not-a-provider-credential',
             refresh_token = NULL, token_expires_at = NULL,
             scopes = ARRAY['upload'], connection_status = 'connected',
             token_refresh_next_attempt_at = NULL,
             token_refresh_lease_expires_at = NULL,
             token_refresh_event_id = NULL,
             token_refresh_attempt_count = 0,
             token_refresh_last_error = NULL,
             reconnect_notified_at = NULL, updated_at = now()
         WHERE id = '50000000-0000-4000-8000-000000000001'`,
      );
    });
    await systemPoolFor(env).end();
  });

  it("leases, publishes, and closes an outbox event once", async () => {
    const eventId = "92000000-0000-4000-8000-000000000001";
    send.mockClear();
    await runSystemTransaction(env, async (client) => {
      await client.query(
        "DELETE FROM outbox_events WHERE state IN ('pending', 'failed', 'leased')",
      );
      await client.query(
        `INSERT INTO outbox_events
           (id, org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload)
         VALUES (
           $1, $2, 'asset.processing.requested', 'asset',
           '40000000-0000-4000-8000-000000000001',
           'automation-integration-relay',
           '{
             "asset_id":"40000000-0000-4000-8000-000000000001",
             "request_id":"automation-asset-request"
           }'::jsonb
         )`,
        [eventId, organizationId],
      );
    });

    const relayed = await runRelay(env);
    expect(relayed.failed).toBe(0);
    expect(relayed.claimed).toBeGreaterThanOrEqual(1);
    expect(relayed.published).toBe(relayed.claimed);
    expect(send).toHaveBeenCalledWith([
      {
        body: expect.objectContaining({
          aggregate_id: "40000000-0000-4000-8000-000000000001",
          event_id: eventId,
          payload: {
            asset_id: "40000000-0000-4000-8000-000000000001",
          },
          request_id: "automation-asset-request",
          type: "outbox.event",
        }),
      },
    ]);
    await expect(runRelay(env)).resolves.toEqual({
      claimed: 0,
      dead: 0,
      failed: 0,
      published: 0,
    });
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{ state: string }>(
        "SELECT state FROM outbox_events WHERE id = $1",
        [eventId],
      );
      expect(result.rows[0]?.state).toBe("published");
    });
  });

  it("replays a failed Queue publication without leaking the failing URL", async () => {
    const eventId = "92000000-0000-4000-8000-000000000009";
    send.mockClear();
    send.mockRejectedValueOnce(new Error("queue unavailable at https://signed.example/private"));
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM outbox_events WHERE state IN ('pending', 'failed', 'leased')`,
      );
      await client.query(
        `INSERT INTO outbox_events
           (id, org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload)
         VALUES (
           $1, $2, 'asset.processing.requested', 'asset',
           '40000000-0000-4000-8000-000000000001',
           'automation-integration-relay-failure',
           '{"asset_id":"40000000-0000-4000-8000-000000000001"}'::jsonb
         )`,
        [eventId, organizationId],
      );
    });

    const failed = await runRelay(env);
    expect(failed).toMatchObject({ failed: 1, published: 0 });
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        attempt_count: number;
        last_error: string;
        state: string;
      }>("SELECT state, attempt_count, last_error FROM outbox_events WHERE id = $1", [eventId]);
      expect(result.rows[0]).toEqual({
        attempt_count: 1,
        last_error: "queue unavailable at [REDACTED_URL]",
        state: "failed",
      });
      await client.query("UPDATE outbox_events SET available_at = now() WHERE id = $1", [eventId]);
    });

    const replayed = await runRelay(env);
    expect(replayed).toMatchObject({ failed: 0, published: 1 });
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        attempt_count: number;
        last_error: string | null;
        state: string;
      }>("SELECT state, attempt_count, last_error FROM outbox_events WHERE id = $1", [eventId]);
      expect(result.rows[0]).toEqual({
        attempt_count: 2,
        last_error: null,
        state: "published",
      });
    });
  });

  it("replays an expired lease after Queue acceptance with the same event identity", async () => {
    const eventId = "92000000-0000-4000-8000-000000000010";
    send.mockClear();
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM outbox_events WHERE state IN ('pending', 'failed', 'leased')`,
      );
      await client.query(
        `INSERT INTO outbox_events
           (id, org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload,
            state, attempt_count, lease_expires_at)
         VALUES (
           $1, $2, 'asset.processing.requested', 'asset',
           '40000000-0000-4000-8000-000000000001',
           'automation-integration-post-send-crash',
           '{"asset_id":"40000000-0000-4000-8000-000000000001"}'::jsonb,
           'leased', 1, now() - INTERVAL '1 second'
         )`,
        [eventId, organizationId],
      );
    });

    const replayed = await runRelay(env);
    expect(replayed).toMatchObject({ failed: 0, published: 1 });
    expect(send).toHaveBeenCalledWith([
      {
        body: expect.objectContaining({
          attempt: 2,
          event_id: eventId,
        }),
      },
    ]);
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        attempt_count: number;
        state: string;
      }>("SELECT state, attempt_count FROM outbox_events WHERE id = $1", [eventId]);
      expect(result.rows[0]).toEqual({
        attempt_count: 2,
        state: "published",
      });
    });
  });

  it("routes a distribution outbox row by its authoritative provider", async () => {
    const eventId = "92000000-0000-4000-8000-000000000011";
    const distributionId = "60000000-0000-4000-8000-000000000001";
    youtubePublishSend.mockClear();
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM outbox_events WHERE state IN ('pending', 'failed', 'leased')`,
      );
      await client.query(
        `INSERT INTO outbox_events
           (id, org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload)
         VALUES (
           $1, $2, 'distribution.publish.requested', 'distribution', $3::uuid,
           'automation-integration-provider-route',
           jsonb_build_object('distribution_id', $3::uuid::text, 'version', 1)
         )`,
        [eventId, organizationId, distributionId],
      );
    });

    await expect(runRelay(env)).resolves.toMatchObject({
      failed: 0,
      published: 1,
    });
    expect(youtubePublishSend).toHaveBeenCalledWith([
      {
        body: expect.objectContaining({
          aggregate_id: distributionId,
          event_id: eventId,
          payload: { distribution_id: distributionId },
        }),
      },
    ]);
    const queuedBatch = youtubePublishSend.mock.calls[0]?.[0] as { body: unknown }[] | undefined;
    const queuedMessage = queuedBatch?.[0]?.body;
    expect(queuedMessage).toBeDefined();
    expect(new TextEncoder().encode(JSON.stringify(queuedMessage)).byteLength).toBeLessThan(
      64 * 1_024,
    );
  });

  it("promotes a staged upload through the native engine into a ready rendition", async () => {
    const assetId = "92000000-0000-4000-8000-000000000010";
    const eventId = "automation-integration-processing-e2e";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body, stagingKey } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration promoted",
    });
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");

    const originalKey = `${organizationId}/${assetId}/original`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));

    expect(processor.calls).toHaveLength(1);
    const [call] = processor.calls;
    expect(call?.deadlineSeconds).toBeGreaterThanOrEqual(5);
    expect(call?.deadlineSeconds).toBeLessThanOrEqual(540);
    expect(call).toMatchObject({
      expectedSize: body.byteLength,
      inputKey: originalKey,
      jobId: `asset-media:${organizationId}:${assetId}:${profile}`,
      maximumOutputBytes: imageReservationCeiling,
      outputKey: processingKey,
    });
    expect(harness.bodies.get(originalKey)).toEqual(body);
    expect(harness.bodies.get(readyKey)).toEqual(produced);
    expect(harness.bodies.get(processingKey)).toEqual(produced);

    const inventory = await assetInventory(assetId);
    const staged = inventory.find((row) => row.kind === "staging");
    const original = inventory.find((row) => row.kind === "original");
    const supersededOutput = inventory.find(
      (row) => row.kind === "rendition" && row.status === "superseded",
    );
    const readyOutput = inventory.find((row) => row.kind === "rendition" && row.status === "ready");
    expect(staged).toMatchObject({ r2_key: stagingKey, status: "superseded" });
    expect(original).toMatchObject({
      bytes: String(body.byteLength),
      content_type: "image/png",
      r2_key: originalKey,
      status: "ready",
    });
    expect(supersededOutput).toMatchObject({
      bytes: String(produced.byteLength),
      profile,
      r2_key: processingKey,
    });
    expect(readyOutput).toMatchObject({
      bytes: String(produced.byteLength),
      content_type: "image/jpeg",
      profile,
      r2_key: readyKey,
    });
    expect(inventory).toHaveLength(4);

    expect(call?.outputGrantDeadlineMs).toBeTypeOf("number");
    expect(supersededOutput?.write_hold_until).toBeInstanceOf(Date);
    const outputHoldMs = Number(supersededOutput?.write_hold_until);
    const outputDeadlineMs = Number(call?.outputGrantDeadlineMs);
    expect(outputDeadlineMs).toBeLessThanOrEqual(outputHoldMs);
    expect(outputHoldMs - outputDeadlineMs).toBeLessThan(10_000);

    const renditions = await assetRenditions(assetId);
    expect(renditions).toHaveLength(1);
    expect(renditions[0]).toMatchObject({
      object_id: readyOutput?.id,
      profile,
      status: "ready",
    });
    expect(renditions.map((row) => row.object_id)).not.toContain(original?.id);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      height: 240,
      status: "ready",
      width: 320,
    });
  });

  it("bounds the minted output capability by the persisted write-hold deadline", async () => {
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);

    const bound = new Date(Date.now() + 120_000);
    const urls = await Effect.runPromise(
      processorJobUrlsEffect(processorEnv(processor), {
        inputKey: `${organizationId}/92000000-0000-4000-8000-000000000001/original`,
        outputExpiresAt: bound,
        outputKey:
          "staging/20000000-0000-4000-8000-000000000001/92000000-0000-4000-8000-000000000001/processing-image_auto_4096_long_edge",
      }),
    );
    const deadlineMs = grantDeadlineMsFromUrl(urls.output_url);
    expect(deadlineMs).toBeTypeOf("number");
    expect(deadlineMs!).toBeLessThanOrEqual(bound.getTime());
    expect(bound.getTime() - deadlineMs!).toBeLessThan(2_000);
    expect(new URL(urls.output_url).searchParams.get("X-Amz-SignedHeaders")).toBe(
      "host;if-none-match",
    );
    expect(new URL(urls.input_url).searchParams.get("X-Amz-Expires")).toBe("900");

    const exit = await Effect.runPromiseExit(
      processorJobUrlsEffect(processorEnv(processor), {
        inputKey: `${organizationId}/92000000-0000-4000-8000-000000000001/original`,
        outputExpiresAt: new Date(Date.now() - 1_000),
        outputKey:
          "staging/20000000-0000-4000-8000-000000000001/92000000-0000-4000-8000-000000000001/processing-image_auto_4096_long_edge",
      }),
    );
    expect(exit._tag).toBe("Failure");
    const failure =
      exit._tag === "Failure"
        ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
        : undefined;
    expect(failure).toBeInstanceOf(NativeProcessorError);
    expect(failure).toMatchObject({
      code: "processor_unavailable",
      message: expect.stringMatching(/elapsed/i),
      retryable: true,
    });
  });

  it("settles a redelivered event by adoption with no second engine run", async () => {
    const assetId = "92000000-0000-4000-8000-000000000011";
    const eventA = "automation-integration-processing-redeliver-a";
    const eventB = "automation-integration-processing-redeliver-b";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body, stagingKey } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration redelivery",
    });
    const originalKey = `${organizationId}/${assetId}/original`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    harness.put(originalKey, body, "image/png");
    harness.put(readyKey, produced, "image/jpeg");
    const originalObjectId = await runSystemTransaction(env, async (client) => {
      const original = await client.query<{ id: string }>(
        `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes, etag,
              sha256, content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, $6, $7, 'image/png', 'ready')
           RETURNING id`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          originalKey,
          body.byteLength,
          (await sha256Hex(body)).slice(0, 32),
          await sha256Hex(body),
        ],
      );
      const ready = await client.query<{ id: string }>(
        `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
              etag, sha256, content_type, width, height, status)
           VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, $8, 'image/jpeg',
                   320, 240, 'ready')
           RETURNING id`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          readyKey,
          produced.byteLength,
          (await sha256Hex(produced)).slice(0, 32),
          await sha256Hex(produced),
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
             (org_id, asset_id, brand_profile_id, profile, object_id, status)
           VALUES ($1, $2, $3, $4, $5, 'ready'),
                  ($1, $2, $3, 'original', $6, 'ready')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          ready.rows[0]!.id,
          original.rows[0]!.id,
        ],
      );
      return original.rows[0]!.id;
    });
    expect(originalObjectId).toMatch(/^[0-9a-f-]{36}$/);
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventA, assetId))),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventA, assetId))),
    ).resolves.toBe("skipped");
    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventB, assetId))),
    ).resolves.toBe("skipped");

    expect(processor.calls).toHaveLength(0);
    expect(harness.copies.filter((copy) => copy.destination === readyKey)).toHaveLength(0);
    expect(harness.bodies.get(readyKey)).toEqual(produced);
    const inventory = await assetInventory(assetId);
    expect(
      inventory.filter((row) => row.kind === "rendition" && row.status === "ready"),
    ).toHaveLength(1);
    expect(inventory.find((row) => row.kind === "staging")).toMatchObject({
      r2_key: stagingKey,
      status: "superseded",
    });
    await expect(processingState(assetId, eventA)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
    await expect(processingState(assetId, eventB)).resolves.toMatchObject({
      event_outcome: "skipped",
    });
  });

  it("converges a re-queued Asset with a committed rendition to 'ready' without re-running the engine", async () => {
    const assetId = "92000000-0000-4000-8000-000000000012";
    const eventId = "automation-integration-processing-requeued-adopt";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body, stagingKey } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration requeued adoption",
    });
    const originalKey = `${organizationId}/${assetId}/original`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    harness.put(originalKey, body, "image/png");
    harness.put(readyKey, produced, "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes, etag,
              sha256, content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, $6, $7, 'image/png', 'ready')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          originalKey,
          body.byteLength,
          (await sha256Hex(body)).slice(0, 32),
          await sha256Hex(body),
        ],
      );
      const ready = await client.query<{ id: string }>(
        `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
              etag, sha256, content_type, width, height, status)
           VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, $8, 'image/jpeg',
                   320, 240, 'ready')
           RETURNING id`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          readyKey,
          produced.byteLength,
          (await sha256Hex(produced)).slice(0, 32),
          await sha256Hex(produced),
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
             (org_id, asset_id, brand_profile_id, profile, object_id, status)
           VALUES ($1, $2, $3, $4, $5, 'ready'),
                  ($1, $2, $3, 'original', NULL, 'processing')`,
        [organizationId, assetId, seededAlphaProfileId, profile, ready.rows[0]!.id],
      );
    });
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");

    expect(processor.calls).toHaveLength(0);
    expect(harness.copies.filter((copy) => copy.destination === readyKey)).toHaveLength(0);
    expect(harness.bodies.get(readyKey)).toEqual(produced);
    const renditions = await assetRenditions(assetId);
    expect(renditions.find((row) => row.profile === profile)).toMatchObject({
      status: "ready",
    });
    expect(renditions.find((row) => row.profile === "original")).toMatchObject({
      failure_code: "original_superseded",
      object_id: null,
      status: "failed",
    });
    expect(renditions.some((row) => row.status === "processing")).toBe(false);
    expect((await assetInventory(assetId)).find((row) => row.kind === "staging")).toMatchObject({
      r2_key: stagingKey,
      status: "superseded",
    });
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      height: 240,
      status: "ready",
      width: 320,
    });
  });

  it("processes a single upload outbox event exactly once and prevents batch collisions from double-consuming quota", async () => {
    const assetId = "92000000-0000-4000-8000-000000000009";
    const eventId = "automation-integration-batch-collision";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration batch collision",
    });
    const chargedBefore = await chargedObjectBytes(organizationId);
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);
    const message = outboxMessage(eventId, assetId);

    const [firstOutcome, secondOutcome] = await Promise.allSettled([
      Effect.runPromise(processorJob.process(message)),
      Effect.runPromise(processorJob.process(message)),
    ]);
    const outcomes = [firstOutcome, secondOutcome].map((result) =>
      result.status === "fulfilled"
        ? result.value
        : result.reason instanceof Error
          ? result.reason.name
          : String(result.reason),
    );
    expect(
      outcomes.every(
        (outcome) =>
          outcome === "processed" || outcome === "skipped" || outcome === "RetryableJobError",
      ),
    ).toBe(true);
    expect(outcomes.filter((outcome) => outcome === "processed")).toHaveLength(1);

    await expect(Effect.runPromise(processorJob.process(message))).resolves.toBe("skipped");

    expect(processor.calls).toHaveLength(1);
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    const chargedAfter = await chargedObjectBytes(organizationId);
    expect(chargedAfter - chargedBefore).toBe(BigInt(body.byteLength + 2 * produced.byteLength));
    const readyRenditions = (await assetInventory(assetId)).filter(
      (row) => row.kind === "rendition" && row.status === "ready",
    );
    expect(readyRenditions).toHaveLength(1);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      height: 240,
      status: "ready",
      width: 320,
    });
  });

  it("reclaims an expired lease left after the durable event claim", async () => {
    const assetId = "93000000-0000-4000-8000-000000000017";
    const eventId = "automation-integration-asset-post-claim-crash";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration post claim",
    });
    await runSystemTransaction(env, (client) =>
      client.query(
        `INSERT INTO async_job_events
           (event_key, job_type, aggregate_id, outcome, attempt_count,
            lease_expires_at, org_id, aggregate_type)
         VALUES ($1, 'asset.processing.requested', $2, 'processing', 1,
                 now() - INTERVAL '1 second', $3, 'asset')`,
        [`outbox:${eventId}`, assetId, organizationId],
      ),
    );

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    await expect(processingState(assetId, eventId)).resolves.toEqual({
      attempt_count: 2,
      event_outcome: "succeeded",
      failure_code: null,
      height: 240,
      orphan_armed: false,
      status: "ready",
      width: 320,
    });
  });

  it("adopts a promotion that committed its copy before its inventory rows", async () => {
    const assetId = "93000000-0000-4000-8000-000000000018";
    const eventId = "automation-integration-processing-copy-adopt";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration promotion adoption",
    });
    const originalKey = `${organizationId}/${assetId}/original`;
    harness.put(originalKey, body, "image/png");

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    expect(harness.copies.filter((copy) => copy.destination === originalKey)).toHaveLength(0);
    expect(harness.bodies.get(originalKey)).toEqual(body);
    const inventory = await assetInventory(assetId);
    const originals = inventory.filter((row) => row.kind === "original");
    expect(originals).toHaveLength(1);
    expect(originals[0]).toMatchObject({
      bytes: String(body.byteLength),
      r2_key: originalKey,
      status: "ready",
    });
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
    expect(processor.calls).toHaveLength(1);
  });

  it("recomputes an engine output that was never recorded", async () => {
    const assetId = "93000000-0000-4000-8000-000000000019";
    const eventId = "automation-integration-processing-unrecorded";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration unrecorded output",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    harness.put(processingKey, png(64, 48), "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key,
            reserved_bytes, status, write_hold_until)
         VALUES ($1, $2, $3, 'rendition', $4, $5, 26214400, 'writing',
                 now() + INTERVAL '15 minutes')`,
        [organizationId, assetId, seededAlphaProfileId, profile, processingKey],
      );
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, $4, 'processing')`,
        [organizationId, assetId, seededAlphaProfileId, profile],
      );
    });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    expect(harness.deletes).toContain(processingKey);
    expect(processor.calls).toHaveLength(1);
    const inventory = await assetInventory(assetId);
    expect(
      inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
    ).toMatchObject({
      r2_key: `${organizationId}/${assetId}/rendition-${profile}`,
    });
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("clears a partially recorded staging row back to a clean reservation", async () => {
    const assetId = "93000000-0000-4000-8000-000000000030";
    const eventId = "automation-integration-processing-partial-record";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration partial record",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    harness.put(processingKey, produced, "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
            sha256, content_type, reserved_bytes, status, write_hold_until)
         VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, NULL, $8, 'writing',
                 now() + INTERVAL '15 minutes')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          processingKey,
          produced.byteLength,
          await sha256Hex(produced),
          imageReservationCeiling,
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, $4, 'processing')`,
        [organizationId, assetId, seededAlphaProfileId, profile],
      );
    });
    processor.scripted.push({
      error: {
        code: "engine_overloaded",
        message: "engine is overloaded",
        retryable: true,
      },
      kind: "failure",
    });
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);
    const message = outboxMessage(eventId, assetId);

    await expect(Effect.runPromise(processorJob.process(message))).rejects.toThrow(
      "engine is overloaded",
    );

    const cleared = (await assetInventory(assetId)).find(
      (row) => row.kind === "rendition" && row.status === "writing",
    );
    expect(cleared).toMatchObject({
      bytes: null,
      content_type: null,
      r2_key: processingKey,
      reserved_bytes: String(imageReservationCeiling),
      sha256: null,
      status: "writing",
    });
    expect(harness.deletes).toContain(processingKey);
    expect(processor.calls).toHaveLength(1);

    await expect(Effect.runPromise(processorJob.process(message))).resolves.toBe("processed");
    expect(processor.calls).toHaveLength(2);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      height: 240,
      status: "ready",
      width: 320,
    });
  });

  it("holds a crash-checkpoint output at its full reservation and retries it at full quota without a second charge", async () => {
    const assetId = "93000000-0000-4000-8000-000000000031";
    const holderAssetId = "93000000-0000-4000-8000-000000000032";
    const eventId = "automation-integration-processing-quota-checkpoint";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const storageCeiling = storageLimit;
    try {
      const { body } = await stagedUploadFixture({
        assetId,
        harness,
        title: "Automation integration quota checkpoint",
      });
      const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
      const produced = engineRenditionBytes(320, 240, await sha256Hex(png(320, 240)));
      harness.put(processingKey, produced, "image/jpeg");
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
              sha256, content_type, width, height, reserved_bytes, status,
              write_hold_until)
           VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, 'image/jpeg', 320,
                   240, $8, 'writing', now() + INTERVAL '15 minutes')`,
          [
            organizationId,
            assetId,
            seededAlphaProfileId,
            profile,
            processingKey,
            produced.byteLength,
            await sha256Hex(produced),
            imageReservationCeiling,
          ],
        );
        await client.query(
          `INSERT INTO asset_renditions
             (org_id, asset_id, brand_profile_id, profile, status)
           VALUES ($1, $2, $3, $4, 'processing')`,
          [organizationId, assetId, seededAlphaProfileId, profile],
        );
      });
      const chargedSoFar = await chargedObjectBytes(organizationId);
      const holderBytes = storageCeiling - body.byteLength - Number(chargedSoFar);
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration quota holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            holderBytes,
          ],
        );
      });

      expect(await chargedObjectBytes(organizationId)).toBe(chargedSoFar + BigInt(holderBytes));

      const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);
      const message = outboxMessage(eventId, assetId);

      await expect(Effect.runPromise(processorJob.process(message))).resolves.toBe("processed");

      expect(processor.calls).toHaveLength(0);
      const inventory = await assetInventory(assetId);
      expect(inventory.find((row) => row.r2_key === processingKey)).toMatchObject({
        bytes: String(produced.byteLength),
        reserved_bytes: null,
        status: "superseded",
      });
      expect(
        inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
      ).toMatchObject({
        bytes: String(produced.byteLength),
        reserved_bytes: null,
      });
      expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
      expect(await chargedObjectBytes(organizationId)).toBe(
        BigInt(storageCeiling) + BigInt(2 * produced.byteLength) - BigInt(imageReservationCeiling),
      );
      await expect(processingState(assetId, eventId)).resolves.toMatchObject({
        event_outcome: "succeeded",
        status: "ready",
      });
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("adopts a recorded engine output instead of recomputing it", async () => {
    const assetId = "93000000-0000-4000-8000-000000000020";
    const eventId = "automation-integration-processing-recorded";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration recorded output",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    harness.put(processingKey, produced, "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
            sha256, content_type, width, height, reserved_bytes, status,
            write_hold_until)
         VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, 'image/jpeg', 320,
                 240, 26214400, 'writing', now() + INTERVAL '15 minutes')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          processingKey,
          produced.byteLength,
          await sha256Hex(produced),
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, $4, 'processing')`,
        [organizationId, assetId, seededAlphaProfileId, profile],
      );
    });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    expect(processor.calls).toHaveLength(0);
    expect(harness.bodies.get(processingKey)).toEqual(produced);
    expect(harness.bodies.get(`${organizationId}/${assetId}/rendition-${profile}`)).toEqual(
      produced,
    );
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      height: 240,
      status: "ready",
      width: 320,
    });
  });

  it("keeps the reservation charged across a retryable engine failure", async () => {
    const assetId = "93000000-0000-4000-8000-000000000021";
    const eventId = "automation-integration-processing-retryable";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration retryable failure",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    processor.scripted.push({
      error: {
        code: "engine_overloaded",
        message: "engine is overloaded",
        retryable: true,
      },
      kind: "failure",
    });
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);
    const message = outboxMessage(eventId, assetId);

    await expect(Effect.runPromise(processorJob.process(message))).rejects.toThrow(
      "engine is overloaded",
    );

    const duringFailure = await assetInventory(assetId);
    const reservation = duringFailure.find(
      (row) => row.kind === "rendition" && row.status === "writing",
    );
    expect(reservation).toMatchObject({
      bytes: null,
      r2_key: processingKey,
      reserved_bytes: String(imageReservationCeiling),
    });
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "failed",
      status: "processing",
    });

    await expect(Effect.runPromise(processorJob.process(message))).resolves.toBe("processed");
    expect(processor.calls).toHaveLength(2);
    const inventory = await assetInventory(assetId);
    expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("fails permanently on a corrupt upload while preserving the charged original", async () => {
    const assetId = "93000000-0000-4000-8000-000000000022";
    const eventId = "automation-integration-processing-permanent";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      body: new TextEncoder().encode("not a png"),
      harness,
      title: "Automation integration permanent failure",
    });
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");

    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      failure_code: "corrupt_media",
      orphan_armed: true,
      status: "failed",
    });
    const inventory = await assetInventory(assetId);
    expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
    expect(inventory.find((row) => row.kind === "original")).toMatchObject({
      status: "ready",
    });
    expect(inventory.find((row) => row.r2_key === readyKey)).toBeUndefined();
    const renditions = await assetRenditions(assetId);
    expect(renditions.find((row) => row.profile === profile)).toMatchObject({
      failure_code: "corrupt_media",
      status: "failed",
    });
    expect(harness.bodies.has(readyKey)).toBe(false);
    expect(processor.calls).toHaveLength(1);

    const redelivery = "automation-integration-processing-permanent-redeliver";
    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(redelivery, assetId))),
    ).resolves.toBe("skipped");
    expect(processor.calls).toHaveLength(1);
    expect(harness.bodies.has(readyKey)).toBe(false);
  });

  it("accepts the original when the engine reports no optimization benefit", async () => {
    const assetId = "93000000-0000-4000-8000-000000000023";
    const eventId = "automation-integration-processing-no-benefit";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      contentType: "image/jpeg",
      harness,
      title: "Automation integration no benefit",
    });
    const chargedBefore = await chargedObjectBytes(organizationId);
    processor.scripted.push({ kind: "original_compatible" });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    const inventory = await assetInventory(assetId);
    const original = inventory.find((row) => row.kind === "original");
    expect(
      inventory.filter((row) => row.kind === "rendition" && row.status === "ready"),
    ).toHaveLength(0);
    const renditions = await assetRenditions(assetId);
    expect(renditions.find((row) => row.profile === profile)).toMatchObject({
      object_id: original?.id,
      status: "ready",
    });

    const supersededOutput = inventory.find(
      (row) => row.kind === "rendition" && row.status === "superseded",
    );
    expect(supersededOutput).toMatchObject({
      bytes: null,
      reserved_bytes: String(imageReservationCeiling),
    });
    const chargedAfter = await chargedObjectBytes(organizationId);
    expect(chargedAfter - chargedBefore).toBe(BigInt(body.byteLength + imageReservationCeiling));
    expect(harness.bodies.get(`${organizationId}/${assetId}/original`)).toEqual(body);
    expect(harness.bodies.has(`${organizationId}/${assetId}/rendition-${profile}`)).toBe(false);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("settles a demoted 'original' rendition with the verdict so the orphan sweep can claim the asset", async () => {
    const assetId = "93000000-0000-4000-8000-000000000150";
    const eventId = "automation-integration-processing-demoted-original";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration demoted original",
    });
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, 'original', 'processing')`,
        [organizationId, assetId, seededAlphaProfileId],
      );
    });
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");

    const renditions = await assetRenditions(assetId);
    expect(renditions.find((row) => row.profile === profile)).toMatchObject({
      status: "ready",
    });
    expect(renditions.find((row) => row.profile === "original")).toMatchObject({
      failure_code: "original_superseded",
      object_id: null,
      status: "failed",
    });
    expect(renditions.some((row) => row.status === "processing")).toBe(false);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });

    const pinnedDeadlines = await runSystemTransaction(env, async (client) => {
      const rows = await client.query<{
        id: string;
        orphan_delete_after: Date | null;
        orphaned_at: Date | null;
      }>(
        `SELECT id, orphaned_at, orphan_delete_after
         FROM assets
         WHERE orphan_delete_after IS NOT NULL
           AND id <> $1`,
        [assetId],
      );
      await client.query(
        `UPDATE assets
         SET orphan_delete_after = now() + INTERVAL '30 days',
             updated_at = now()
         WHERE orphan_delete_after IS NOT NULL
           AND id <> $1`,
        [assetId],
      );
      await client.query(
        `UPDATE assets
         SET orphaned_at = now() - INTERVAL '8 days',
             orphan_delete_after = now() - INTERVAL '1 day',
             updated_at = now()
         WHERE id = $1`,
        [assetId],
      );
      await client.query(
        `UPDATE assets
         SET updated_at = now()
         WHERE status IN ('processing', 'deleting')`,
      );
      return rows.rows;
    });
    try {
      await expect(Effect.runPromise(processorJob.runMaintenance)).resolves.toMatchObject({
        orphan_assets_claimed: 1,
      });

      await runSystemTransaction(env, async (client) => {
        const claimed = await client.query<{
          deletion_events: string;
          status: string;
        }>(
          `SELECT asset.status,
                  (SELECT count(*)::text FROM outbox_events AS event
                   WHERE event.aggregate_id = asset.id
                     AND event.topic = 'asset.deletion.requested')
                    AS deletion_events
           FROM assets AS asset
           WHERE asset.id = $1`,
          [assetId],
        );
        expect(claimed.rows[0]).toEqual({
          deletion_events: "1",
          status: "deleting",
        });
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        for (const row of pinnedDeadlines) {
          await client.query(
            `UPDATE assets
             SET orphaned_at = $2, orphan_delete_after = $3, updated_at = now()
             WHERE id = $1`,
            [row.id, row.orphaned_at, row.orphan_delete_after],
          );
        }
      });
    }
  });

  it("fails permanently when the engine misreports the written size", async () => {
    const assetId = "93000000-0000-4000-8000-000000000024";
    const eventId = "automation-integration-processing-size-mismatch";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration size mismatch",
    });
    processor.scripted.push({ kind: "misreport_size" });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      failure_code: "output_size_mismatch",
      orphan_armed: true,
      status: "failed",
    });
    const inventory = await assetInventory(assetId);
    expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
    expect(inventory.find((row) => row.kind === "original")).toMatchObject({
      status: "ready",
    });
    expect(
      inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
    ).toBeUndefined();
    expect(harness.bodies.has(`${organizationId}/${assetId}/rendition-${profile}`)).toBe(false);
  });

  it("fails permanently when storage and the engine disagree on the checksum", async () => {
    const assetId = "93000000-0000-4000-8000-000000000025";
    const eventId = "automation-integration-processing-checksum-race";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration checksum race",
    });
    processor.scripted.push({ kind: "misreport_checksum" });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      failure_code: "output_checksum_mismatch",
      orphan_armed: true,
      status: "failed",
    });
    const inventory = await assetInventory(assetId);
    expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
    expect(inventory.find((row) => row.kind === "original")).toMatchObject({
      status: "ready",
    });
  });

  it("never overwrites a publish-ready object left by an earlier attempt", async () => {
    const assetId = "93000000-0000-4000-8000-000000000026";
    const eventId = "automation-integration-processing-ready-race";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration ready race",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    harness.put(processingKey, produced, "image/jpeg");
    harness.put(readyKey, produced, "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
            sha256, content_type, width, height, reserved_bytes, status,
            write_hold_until)
         VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, 'image/jpeg', 320,
                 240, 26214400, 'writing', now() + INTERVAL '15 minutes')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          processingKey,
          produced.byteLength,
          await sha256Hex(produced),
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, $4, 'processing')`,
        [organizationId, assetId, seededAlphaProfileId, profile],
      );
    });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    expect(harness.copies.filter((copy) => copy.destination === readyKey)).toHaveLength(0);
    expect(harness.bodies.get(readyKey)).toEqual(produced);
    expect(processor.calls).toHaveLength(0);
    const inventory = await assetInventory(assetId);
    expect(
      inventory.filter((row) => row.kind === "rendition" && row.status === "ready"),
    ).toHaveLength(1);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("fails permanently when no output capacity can be reserved", async () => {
    const assetId = "93000000-0000-4000-8000-000000000027";
    const holderAssetId = "93000000-0000-4000-8000-000000000028";
    const eventId = "automation-integration-processing-no-capacity";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration capacity holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png',
                   'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            storageLimit,
          ],
        );
      });
      await stagedUploadFixture({
        assetId,
        harness,
        title: "Automation integration no capacity",
      });

      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage(eventId, assetId),
          ),
        ),
      ).resolves.toBe("processed");

      expect(processor.calls).toHaveLength(0);
      const inventory = await assetInventory(assetId);
      expect(
        inventory.find((row) => row.kind === "rendition" || row.status === "writing"),
      ).toBeUndefined();
      await expect(processingState(assetId, eventId)).resolves.toMatchObject({
        failure_code: "storage_limit_reached",
        orphan_armed: true,
        status: "failed",
      });
      expect(harness.bodies.has(`${organizationId}/${assetId}/rendition-${profile}`)).toBe(false);
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("fails permanently when the staged bytes no longer match the pinned identity", async () => {
    const assetId = "93000000-0000-4000-8000-000000000029";
    const eventId = "automation-integration-processing-source-race";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { stagingKey } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration source race",
    });
    harness.put(stagingKey, png(160, 120), "image/png");

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      failure_code: "source_checksum_changed",
      orphan_armed: true,
      status: "failed",
    });
    const inventory = await assetInventory(assetId);
    expect(inventory.find((row) => row.kind === "original")).toBeUndefined();
    expect(
      inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
    ).toBeUndefined();
    expect(harness.bodies.has(`${organizationId}/${assetId}/original`)).toBe(false);
    expect(processor.calls).toHaveLength(0);
  });
  it("records the engine's decoded facts on an accepted original object", async () => {
    const assetId = "93000000-0000-4000-8000-000000000081";
    const eventId = "automation-integration-processing-no-benefit-video";
    const profile = "video_h264_aac_1920x1080";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      assetType: "video",
      body: png(640, 360),
      contentType: "video/mp4",
      harness,
      title: "Automation integration no benefit video",
    });
    processor.scripted.push({ kind: "original_compatible" });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    const original = (await assetInventory(assetId)).find((row) => row.kind === "original");
    expect(original).toMatchObject({
      bytes: String(body.byteLength),
      content_type: "video/mp4",
      status: "ready",
    });
    expect(Number(original?.duration_sec)).toBe(body.byteLength / 10);
    expect(Number(original?.width)).toBe(640);
    expect(Number(original?.height)).toBe(360);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      height: 360,
      status: "ready",
      width: 640,
    });
    expect(await assetRenditions(assetId)).toEqual([
      expect.objectContaining({
        object_id: original?.id,
        profile,
        status: "ready",
      }),
    ]);
  });

  it("counts a live upload reservation before granting any new capacity", async () => {
    const controlAssetId = "93000000-0000-4000-8000-000000000071";
    const blockedAssetId = "93000000-0000-4000-8000-000000000072";
    const pendingAssetId = "93000000-0000-4000-8000-000000000073";
    const holderAssetId = "93000000-0000-4000-8000-000000000074";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const body = png(320, 240);
    const sourceBytes = body.byteLength;
    const ceiling = storageLimit;
    const chargedBase = await chargedObjectBytes(organizationId);
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration quota control', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            ceiling - 2 * sourceBytes - Number(chargedBase),
          ],
        );
      });
      await stagedUploadFixture({
        assetId: controlAssetId,
        body,
        harness,
        title: "Automation integration quota control asset",
      });
      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage("automation-integration-processing-quota-control", controlAssetId),
          ),
        ),
      ).resolves.toBe("processed");
      expect(
        (await assetInventory(controlAssetId)).find((row) => row.kind === "original"),
      ).toMatchObject({ status: "ready" });
      await expect(
        processingState(controlAssetId, "automation-integration-processing-quota-control"),
      ).resolves.toMatchObject({ failure_code: "storage_limit_reached" });

      await pendingUploadFixture({
        assetId: pendingAssetId,
        bytes: 1,
        title: "Automation integration pending upload",
      });
      await stagedUploadFixture({
        assetId: blockedAssetId,
        body,
        harness,
        title: "Automation integration quota blocked asset",
      });
      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage("automation-integration-processing-quota-blocked", blockedAssetId),
          ),
        ),
      ).resolves.toBe("processed");

      await expect(
        processingState(blockedAssetId, "automation-integration-processing-quota-blocked"),
      ).resolves.toMatchObject({
        failure_code: "storage_limit_reached",
        orphan_armed: true,
        status: "failed",
      });
      const blocked = await assetInventory(blockedAssetId);
      expect(blocked.find((row) => row.kind === "original")).toBeUndefined();
      expect(blocked.find((row) => row.reserved_bytes !== null)).toBeUndefined();
      expect(harness.bodies.has(`${organizationId}/${blockedAssetId}/original`)).toBe(false);
      expect(processor.calls).toHaveLength(0);
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = ANY($1::uuid[])", [
          [holderAssetId, pendingAssetId],
        ]),
      );
    }
  });

  it("serializes concurrent source promotions so one cannot oversubscribe the other", async () => {
    const firstAssetId = "93000000-0000-4000-8000-000000000075";
    const secondAssetId = "93000000-0000-4000-8000-000000000076";
    const holderAssetId = "93000000-0000-4000-8000-000000000077";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const body = png(320, 240);
    const sourceBytes = body.byteLength;
    const ceiling = storageLimit;
    const chargedBase = await chargedObjectBytes(organizationId);
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration promotion holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            ceiling - 3 * sourceBytes - Number(chargedBase),
          ],
        );
      });
      await stagedUploadFixture({
        assetId: firstAssetId,
        body,
        harness,
        title: "Automation integration promotion first",
      });
      await stagedUploadFixture({
        assetId: secondAssetId,
        body,
        harness,
        title: "Automation integration promotion second",
      });

      await Promise.all([
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage("automation-integration-processing-promotion-first", firstAssetId),
          ),
        ),
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage("automation-integration-processing-promotion-second", secondAssetId),
          ),
        ),
      ]);

      const firstOriginal = (await assetInventory(firstAssetId)).find(
        (row) => row.kind === "original",
      );
      const secondOriginal = (await assetInventory(secondAssetId)).find(
        (row) => row.kind === "original",
      );
      expect([firstOriginal, secondOriginal].filter(Boolean)).toHaveLength(1);
      const refused = [firstAssetId, secondAssetId].filter((id) =>
        id === firstAssetId ? !firstOriginal : !secondOriginal,
      );
      expect(refused).toHaveLength(1);
      await expect(
        processingState(
          refused[0]!,
          refused[0] === firstAssetId
            ? "automation-integration-processing-promotion-first"
            : "automation-integration-processing-promotion-second",
        ),
      ).resolves.toMatchObject({
        failure_code: "storage_limit_reached",
        status: "failed",
      });
      expect(
        (await assetInventory(refused[0]!)).find((row) => row.reserved_bytes !== null),
      ).toBeUndefined();
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("commits the rendition when headroom fits two real copies but not the media ceiling", async () => {
    const assetId = "93000000-0000-4000-8000-000000000082";
    const holderAssetId = "93000000-0000-4000-8000-000000000083";
    const eventId = "automation-integration-processing-headroom-two-copies";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    try {
      const { body } = await stagedUploadFixture({
        assetId,
        harness,
        title: "Automation integration headroom two copies",
      });
      const producedSha = await sha256Hex(engineRenditionBytes(320, 240, await sha256Hex(body)));
      const outputBytes = 44;
      const chargedSoFar = await chargedObjectBytes(organizationId);
      const ceiling = BigInt(storageLimit);
      const holderBytes = Number(ceiling - chargedSoFar) - body.byteLength - 2 * outputBytes;
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration headroom holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            holderBytes,
          ],
        );
      });

      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage(eventId, assetId),
          ),
        ),
      ).resolves.toBe("processed");

      const inventory = await assetInventory(assetId);
      const rendition = inventory.find((row) => row.kind === "rendition" && row.status === "ready");
      expect(rendition).toMatchObject({
        bytes: String(outputBytes),
        reserved_bytes: null,
        sha256: producedSha,
      });
      await expect(processingState(assetId, eventId)).resolves.toMatchObject({
        status: "ready",
      });
      expect(await chargedObjectBytes(organizationId)).toBe(ceiling);
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("refuses the protected copy when headroom is under twice the real output", async () => {
    const assetId = "93000000-0000-4000-8000-000000000084";
    const holderAssetId = "93000000-0000-4000-8000-000000000085";
    const eventId = "automation-integration-processing-headroom-refused";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    try {
      const { body } = await stagedUploadFixture({
        assetId,
        harness,
        title: "Automation integration headroom refused",
      });
      const outputBytes = 44;
      const chargedSoFar = await chargedObjectBytes(organizationId);
      const ceiling = BigInt(storageLimit);
      const holderBytes = Number(ceiling - chargedSoFar) - body.byteLength - 2 * outputBytes + 1;
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration headroom holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            holderBytes,
          ],
        );
      });

      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage(eventId, assetId),
          ),
        ),
      ).resolves.toBe("processed");

      await expect(processingState(assetId, eventId)).resolves.toMatchObject({
        failure_code: "storage_limit_reached",
        orphan_armed: true,
        status: "failed",
      });
      const inventory = await assetInventory(assetId);
      expect(
        inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
      ).toBeUndefined();
      expect(inventory.find((row) => row.status === "writing")).toBeUndefined();
      expect(inventory.find((row) => row.r2_key.endsWith(`rendition-${profile}`))).toBeUndefined();
      expect(harness.bodies.has(`${organizationId}/${assetId}/rendition-${profile}`)).toBe(false);
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("adopts a settled staging output without double-charging on replay", async () => {
    const assetId = "93000000-0000-4000-8000-000000000086";
    const eventId = "automation-integration-processing-settled-replay";
    const profile = "image_auto_4096_long_edge";
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration settled replay",
    });
    const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
    const producedSha = await sha256Hex(produced);
    harness.put(processingKey, produced, "image/jpeg");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key,
            bytes, sha256, content_type, status, write_hold_until)
         VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, 'image/jpeg',
                 'writing', now() + interval '1 hour')`,
        [
          organizationId,
          assetId,
          seededAlphaProfileId,
          profile,
          processingKey,
          produced.byteLength,
          producedSha,
        ],
      );
      await client.query(
        `INSERT INTO asset_renditions
           (org_id, asset_id, brand_profile_id, profile, status)
         VALUES ($1, $2, $3, $4, 'processing')
         ON CONFLICT (asset_id, profile) DO NOTHING`,
        [organizationId, assetId, seededAlphaProfileId, profile],
      );
    });
    const chargedBefore = await chargedObjectBytes(organizationId);

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    const inventory = await assetInventory(assetId);
    expect(
      inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
    ).toMatchObject({
      bytes: String(produced.byteLength),
      reserved_bytes: null,
      r2_key: readyKey,
      sha256: producedSha,
    });
    expect(await chargedObjectBytes(organizationId)).toBe(
      chargedBefore + BigInt(body.byteLength + produced.byteLength),
    );
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      status: "ready",
    });
    expect(processor.calls).toHaveLength(0);
  });

  it("re-arms the full reservation before clearing untrusted staged output", async () => {
    const assetId = "93000000-0000-4000-8000-000000000087";
    const holderAssetId = "93000000-0000-4000-8000-000000000088";
    const eventId = "automation-integration-processing-rearm-retry";
    const profile = "image_auto_4096_long_edge";
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    try {
      const { body } = await stagedUploadFixture({
        assetId,
        harness,
        title: "Automation integration re-arm retry",
      });
      const produced = engineRenditionBytes(320, 240, await sha256Hex(body));
      const producedSha = await sha256Hex(produced);
      harness.put(processingKey, produced, "image/jpeg");
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, profile, r2_key,
              bytes, sha256, content_type, status, write_hold_until)
           VALUES ($1, $2, $3, 'rendition', $4, $5, $6, $7, 'image/jpeg',
                   'writing', now() + interval '1 hour')`,
          [
            organizationId,
            assetId,
            seededAlphaProfileId,
            profile,
            processingKey,
            produced.byteLength,
            producedSha,
          ],
        );
        await client.query(
          `INSERT INTO asset_renditions
             (org_id, asset_id, brand_profile_id, profile, status)
           VALUES ($1, $2, $3, $4, 'processing')
           ON CONFLICT (asset_id, profile) DO NOTHING`,
          [organizationId, assetId, seededAlphaProfileId, profile],
        );
      });
      const chargedSoFar = await chargedObjectBytes(organizationId);
      const ceiling = BigInt(storageLimit);
      const holderBytes =
        Number(ceiling - chargedSoFar) -
        body.byteLength -
        Number(imageReservationCeiling) +
        produced.byteLength +
        1;
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration re-arm holder', 'ready')`,
          [holderAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready')`,
          [
            organizationId,
            holderAssetId,
            seededAlphaProfileId,
            `${organizationId}/${holderAssetId}/original`,
            holderBytes,
          ],
        );
      });
      harness.put(processingKey, png(160, 120), "image/jpeg");

      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage(eventId, assetId),
          ),
        ),
      ).rejects.toThrow("room to re-arm");

      const duringFailure = await assetInventory(assetId);
      expect(duringFailure.find((row) => row.r2_key === processingKey)).toMatchObject({
        bytes: String(produced.byteLength),
        reserved_bytes: null,
        status: "writing",
      });
      expect(harness.bodies.has(processingKey)).toBe(true);

      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
      await expect(
        Effect.runPromise(
          assetJobProcessor(processorEnv(processor), harness.storage).process(
            outboxMessage(eventId, assetId),
          ),
        ),
      ).resolves.toBe("processed");

      const rearmCall = processor.calls.find((call) => call.outputKey === processingKey);
      expect(rearmCall?.maximumOutputBytes).toBe(Number(imageReservationCeiling));
      const inventory = await assetInventory(assetId);
      expect(
        inventory.find((row) => row.kind === "rendition" && row.status === "ready"),
      ).toMatchObject({
        bytes: String(produced.byteLength),
        reserved_bytes: null,
      });
      await expect(processingState(assetId, eventId)).resolves.toMatchObject({
        status: "ready",
      });
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM assets WHERE id = $1", [holderAssetId]),
      );
    }
  });

  it("reserves the protected rendition key before copying into it", async () => {
    const assetId = "93000000-0000-4000-8000-000000000078";
    const eventId = "automation-integration-processing-ready-reserved";
    const profile = "image_auto_4096_long_edge";
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processingKey = `staging/${readyKey.replace(`rendition-`, "processing-")}`;
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration ready copy reserved",
    });
    const chargedBeforePromotion = await chargedObjectBytes(organizationId);
    let pendingRowAtCopyTime: InventoryRow | undefined;
    harness.copyProbe.current = async ({ destination }) => {
      if (destination !== readyKey) return;
      pendingRowAtCopyTime = (await assetInventory(assetId)).find((row) => row.r2_key === readyKey);
    };

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    expect(pendingRowAtCopyTime).toMatchObject({
      bytes: null,
      status: "writing",
    });
    expect(pendingRowAtCopyTime?.reserved_bytes).toMatch(/^\d+$/);
    const produced = harness.bodies.get(processingKey);
    expect(pendingRowAtCopyTime?.reserved_bytes).toBe(String(produced?.byteLength));
    expect(chargedBeforePromotion).toBeGreaterThan(0n);
    const settled = (await assetInventory(assetId)).find((row) => row.r2_key === readyKey);
    expect(settled).toMatchObject({
      bytes: String(produced?.byteLength),
      reserved_bytes: null,
      status: "ready",
    });
    expect(harness.bodies.get(readyKey)).toEqual(produced);
    expect(body.byteLength).toBeGreaterThan(0);
  });

  it("never publishes an original the engine refused to decode", async () => {
    const assetId = "93000000-0000-4000-8000-000000000079";
    const eventId = "automation-integration-processing-original-unpublishable";
    const originalKey = `${organizationId}/${assetId}/original`;
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      body: new Uint8Array([1, 2, 3, 4]),
      contentType: "image/png",
      harness,
      title: "Automation integration corrupt source",
    });

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    const original = (await assetInventory(assetId)).find((row) => row.kind === "original");
    expect(original).toMatchObject({ r2_key: originalKey, status: "ready" });
    const renditions = await assetRenditions(assetId);
    expect(renditions.filter((row) => row.status === "ready")).toHaveLength(0);
    expect(renditions.map((row) => row.object_id)).not.toContain(original?.id);
    expect(
      harness.bodies.has(`${organizationId}/${assetId}/rendition-image_auto_4096_long_edge`),
    ).toBe(false);
    await expect(processingState(assetId, eventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      failure_code: "corrupt_media",
      status: "failed",
    });
  });

  it("adopts a protected copy that landed before its row was settled", async () => {
    const assetId = "93000000-0000-4000-8000-000000000080";
    const eventId = "automation-integration-processing-pending-copy";
    const originalKey = `${organizationId}/${assetId}/original`;
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    const { body, metadata } = await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration pending original copy",
    });
    harness.put(originalKey, body, "image/png");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, reserved_bytes,
            content_type, status, write_hold_until)
         VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'writing',
                 now() + interval '15 minutes')`,
        [organizationId, assetId, seededAlphaProfileId, originalKey, body.byteLength],
      );
    });
    const chargedBefore = await chargedObjectBytes(organizationId);

    await expect(
      Effect.runPromise(
        assetJobProcessor(processorEnv(processor), harness.storage).process(
          outboxMessage(eventId, assetId),
        ),
      ),
    ).resolves.toBe("processed");

    const inventory = await assetInventory(assetId);
    const originals = inventory.filter((row) => row.kind === "original");
    expect(originals).toHaveLength(1);
    expect(originals[0]).toMatchObject({
      bytes: String(body.byteLength),
      etag: metadata.etag,
      reserved_bytes: null,
      r2_key: originalKey,
      status: "ready",
    });
    const chargedAfter = await chargedObjectBytes(organizationId);
    const rendition = inventory.find((row) => row.kind === "rendition");
    const output = rendition && harness.bodies.get(rendition.r2_key);
    if (!output) throw new Error("The processing fixture produced no ready object");
    expect(chargedAfter - chargedBefore).toBe(BigInt(2 * output.byteLength));
  });

  it("replays deletion when storage acknowledgement is lost", async () => {
    const assetId = "93000000-0000-4000-8000-000000000012";
    const eventId = "automation-integration-asset-delete-ambiguous";
    const key = `${organizationId}/${assetId}/original`;
    const usageBefore = await currentStorageBytes();
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            file_size, mime_type, status)
         VALUES ($1, $2, $4, $3, 'image',
                 'Automation integration delete ambiguous', 24, 'image/png',
                 'deleting')`,
        [assetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
            content_type, status)
         VALUES ($1, $2, $3, 'original', $4, 24, 'image/png', 'ready')`,
        [organizationId, assetId, seededAlphaProfileId, key],
      );
      await client.query(
        `UPDATE usage_records
         SET storage_bytes = storage_bytes + 24, updated_at = now()
         WHERE org_id = $1 AND period = $2`,
        [organizationId, currentUsagePeriod],
      );
    });
    const harness = objectStoreHarness();
    harness.put(key, png(8, 8), "image/png");
    let lostAcknowledgement = true;
    const ambiguousStorage: ObjectStore = {
      ...harness.storage,
      delete: vi.fn(async (objectKey) => {
        await harness.storage.delete(objectKey);
        if (lostAcknowledgement) {
          lostAcknowledgement = false;
          throw new Error("storage delete acknowledgement was lost");
        }
      }),
    };
    const message = outboxMessage(eventId, assetId, "asset.deletion.requested");

    await expect(
      Effect.runPromise(assetJobProcessor(env, ambiguousStorage).process(message)),
    ).rejects.toThrow("storage delete acknowledgement was lost");
    const failedState = await deletionState(assetId, eventId);
    expect(failedState).toMatchObject({
      event_outcome: "failed",
      status: "deleting",
      storage_bytes: (usageBefore + 24n).toString(),
    });
    expect(failedState.objects).toEqual([
      expect.objectContaining({ r2_key: key, status: "deleting" }),
    ]);

    await expect(
      Effect.runPromise(assetJobProcessor(env, harness.storage).process(message)),
    ).resolves.toBe("processed");
    const settledState = await deletionState(assetId, eventId);
    expect(settledState).toMatchObject({
      event_outcome: "succeeded",
      status: "deleted",
      storage_bytes: usageBefore.toString(),
    });
    expect(settledState.objects).toEqual([
      expect.objectContaining({ r2_key: key, status: "deleted" }),
    ]);
    expect(harness.deletes).toEqual([key, key]);
  });

  it("reclaims each inventoried object exactly once across an interrupted deletion", async () => {
    const assetId = "93000000-0000-4000-8000-000000000015";
    const eventId = "automation-integration-asset-delete-between-objects";
    const originalKey = `${organizationId}/${assetId}/original`;
    const renditionKey = `${organizationId}/${assetId}/rendition-image_auto_4096_long_edge`;
    const usageBefore = await currentStorageBytes();
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            file_size, mime_type, status)
         VALUES ($1, $2, $4, $3, 'image',
                 'Automation integration partial delete', 4096, 'image/png',
                 'deleting')`,
        [assetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, profile, r2_key, bytes,
            content_type, status)
         VALUES ($1, $2, $3, 'original', NULL, $4, 4096, 'image/png', 'ready'),
                ($1, $2, $3, 'rendition', 'image_auto_4096_long_edge', $5,
                 20, 'image/jpeg', 'ready')`,
        [organizationId, assetId, seededAlphaProfileId, originalKey, renditionKey],
      );
      await client.query(
        `UPDATE usage_records
         SET storage_bytes = storage_bytes + 4116, updated_at = now()
         WHERE org_id = $1 AND period = $2`,
        [organizationId, currentUsagePeriod],
      );
    });
    const harness = objectStoreHarness();
    harness.put(originalKey, png(64, 64), "image/png");
    harness.put(renditionKey, new Uint8Array(20), "image/jpeg");
    let failOriginal = true;
    const interruptedStorage: ObjectStore = {
      ...harness.storage,
      delete: vi.fn(async (objectKey) => {
        if (objectKey === originalKey && failOriginal) {
          failOriginal = false;
          throw new Error("processing terminated before original deletion");
        }
        await harness.storage.delete(objectKey);
      }),
    };
    const message = outboxMessage(eventId, assetId, "asset.deletion.requested");

    await expect(
      Effect.runPromise(assetJobProcessor(env, interruptedStorage).process(message)),
    ).rejects.toThrow("processing terminated before original deletion");
    const interruptedState = await deletionState(assetId, eventId);
    expect(interruptedState).toMatchObject({
      event_outcome: "failed",
      status: "deleting",
      storage_bytes: (usageBefore + 4096n).toString(),
    });
    expect(interruptedState.objects).toEqual([
      expect.objectContaining({ r2_key: originalKey, status: "deleting" }),
      expect.objectContaining({ r2_key: renditionKey, status: "deleted" }),
    ]);
    expect(harness.deletes).toEqual([renditionKey]);

    await expect(
      Effect.runPromise(assetJobProcessor(env, harness.storage).process(message)),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(assetJobProcessor(env, harness.storage).process(message)),
    ).resolves.toBe("skipped");
    const settledState = await deletionState(assetId, eventId);
    expect(settledState).toMatchObject({
      event_outcome: "succeeded",
      status: "deleted",
      storage_bytes: usageBefore.toString(),
    });
    expect(settledState.objects).toEqual([
      expect.objectContaining({ r2_key: originalKey, status: "deleted" }),
      expect.objectContaining({ r2_key: renditionKey, status: "deleted" }),
    ]);
    expect(harness.deletes).toEqual([renditionKey, originalKey]);
  });

  it("rolls back the deleting lifecycle commit before replay", async () => {
    const assetId = "93000000-0000-4000-8000-000000000016";
    const eventId = "automation-integration-asset-delete-db-rollback";
    const distributionId = "60000000-0000-4000-8000-000000000001";
    const originalKey = `${organizationId}/${assetId}/original`;
    const usageBefore = await currentStorageBytes();
    const providerOperationId = "97000000-0000-4000-8000-000000000009";
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              file_size, mime_type, status)
           VALUES ($1, $2, $4, $3, 'image',
                   'Automation integration deletion transaction rollback',
                   24, 'image/png', 'deleting')`,
          [assetId, organizationId, userId, seededAlphaProfileId],
        );
        const original = await client.query<{ id: string }>(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
              content_type, status)
           VALUES ($1, $2, $3, 'original', $4, 24, 'image/png', 'ready')
           RETURNING id`,
          [organizationId, assetId, seededAlphaProfileId, originalKey],
        );
        await client.query(
          `INSERT INTO asset_renditions
             (org_id, asset_id, brand_profile_id, profile, object_id, status)
           VALUES ($1, $2, $3, 'original', $4, 'ready')`,
          [organizationId, assetId, seededAlphaProfileId, original.rows[0]!.id],
        );
        await client.query(
          `UPDATE usage_records
           SET storage_bytes = storage_bytes + 24, updated_at = now()
           WHERE org_id = $1 AND period = $2`,
          [organizationId, currentUsagePeriod],
        );
        await client.query(
          `INSERT INTO provider_operations
             (id, org_id, distribution_id, operation, idempotency_key, status)
           VALUES ($1, $2, $3, 'publish', $4, 'started')`,
          [providerOperationId, organizationId, distributionId, `guard:${eventId}`],
        );
        await client.query(
          `INSERT INTO provider_operation_media
             (operation_id, org_id, distribution_id, asset_id,
              brand_profile_id, object_key, position)
           VALUES ($1, $2, $3, $4, $5, $6, 0)`,
          [
            providerOperationId,
            organizationId,
            distributionId,
            assetId,
            seededAlphaProfileId,
            originalKey,
          ],
        );
      });
      const harness = objectStoreHarness();
      harness.put(originalKey, png(8, 8), "image/png");
      const message = outboxMessage(eventId, assetId, "asset.deletion.requested");

      await expect(
        Effect.runPromise(assetJobProcessor(env, harness.storage).process(message)),
      ).rejects.toThrow(/held by an active provider operation/u);
      const rolledBack = await deletionState(assetId, eventId);
      expect(rolledBack).toMatchObject({
        event_outcome: "failed",
        status: "deleting",
        storage_bytes: usageBefore.toString(),
      });
      expect(rolledBack.objects).toEqual([
        expect.objectContaining({ r2_key: originalKey, status: "deleted" }),
      ]);
      await expect(
        runSystemTransaction(env, async (client) => {
          const result = await client.query<{ status: string }>(
            `SELECT status FROM asset_renditions WHERE asset_id = $1`,
            [assetId],
          );
          return result.rows[0]?.status;
        }),
      ).resolves.toBe("ready");

      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM provider_operations WHERE id = $1", [providerOperationId]),
      );
      await expect(
        Effect.runPromise(assetJobProcessor(env, harness.storage).process(message)),
      ).resolves.toBe("processed");
      const settledState = await deletionState(assetId, eventId);
      expect(settledState).toMatchObject({
        event_outcome: "succeeded",
        status: "deleted",
      });
      expect(settledState.storage_bytes).toBe(usageBefore.toString());
      expect(harness.deletes).toEqual([originalKey]);
    } finally {
      await runSystemTransaction(env, (client) =>
        client.query("DELETE FROM provider_operations WHERE id = $1", [providerOperationId]),
      );
    }
  });

  it("quarantines invalid media through the engine verdict and completes deletion", async () => {
    const invalidId = "92000000-0000-4000-8000-000000000003";
    const deleteId = "92000000-0000-4000-8000-000000000004";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId: invalidId,
      body: new TextEncoder().encode("not a png"),
      harness,
      title: "Automation integration invalid",
    });
    const deleteKey = `${organizationId}/${deleteId}/original`;
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            file_size, mime_type, status)
         VALUES ($1, $2, $4, $3, 'image', 'Automation integration deleting',
                 24, 'image/png', 'deleting')`,
        [deleteId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
            content_type, status)
         VALUES ($1, $2, $3, 'original', $4, 24, 'image/png', 'ready')`,
        [organizationId, deleteId, seededAlphaProfileId, deleteKey],
      );
      await client.query(
        `UPDATE usage_records
         SET storage_bytes = storage_bytes + 24, updated_at = now()
         WHERE org_id = $1 AND period = $2`,
        [organizationId, currentUsagePeriod],
      );
    });
    harness.put(deleteKey, png(8, 8), "image/png");
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    const invalidMessage = outboxMessage("automation-integration-invalid", invalidId);
    await expect(Effect.runPromise(processorJob.process(invalidMessage))).resolves.toBe(
      "processed",
    );
    await expect(Effect.runPromise(processorJob.process(invalidMessage))).resolves.toBe("skipped");
    await expect(
      Effect.runPromise(
        processorJob.process(
          outboxMessage("automation-integration-delete", deleteId, "asset.deletion.requested"),
        ),
      ),
    ).resolves.toBe("processed");
    expect(harness.deletes).toEqual([deleteKey]);
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{ id: string; status: string }>(
        "SELECT id, status FROM assets WHERE id IN ($1, $2) ORDER BY id",
        [invalidId, deleteId],
      );
      expect(result.rows).toEqual([
        { id: invalidId, status: "failed" },
        { id: deleteId, status: "deleted" },
      ]);
    });
  });

  it("aborts abandoned multipart uploads during maintenance while leaving DB state untouched", async () => {
    const assetId = "92000000-0000-4000-8000-000000000005";
    const sessionId = "92000000-0000-4000-8000-000000000006";
    const key = `${organizationId}/${assetId}/expired.png`;
    const multipartUploadId = "mp-upload-maintenance-test";
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            status)
         VALUES ($1, $2, $4, $3, 'image', 'Automation integration expired',
                 'pending_upload')`,
        [assetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_upload_sessions
           (id, org_id, asset_id, uploaded_by, strategy, status,
            content_type, file_size, object_key, multipart_upload_id,
            part_size, part_count, max_parallel_parts, expires_at)
         VALUES ($1, $2, $3, $4, 'multipart', 'created',
                 'image/png', 24, $5, $6, 8388608, 2, 4,
                 now() - INTERVAL '2 hours')`,
        [sessionId, organizationId, assetId, userId, key, multipartUploadId],
      );
      await client.query(
        `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
         VALUES ($1, $2, 24)`,
        [sessionId, organizationId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, content_type,
            status)
         VALUES ($1, $2, $3, 'staging', $4, 'image/png', 'writing')`,
        [organizationId, assetId, seededAlphaProfileId, key],
      );
    });
    const harness = objectStoreHarness();
    const result = await Effect.runPromise(assetJobProcessor(env, harness.storage).runMaintenance);
    expect(result).toMatchObject({
      cleanup_errors: 0,
      expired_sessions: 1,
    });
    expect(harness.multipartAborts).toContain(multipartUploadId);
    await runSystemTransaction(env, async (client) => {
      const state = await client.query<{
        asset_status: string;
        object_hold: Date | null;
        object_reserved: string | null;
        object_status: string;
        reservation_state: string;
        session_status: string;
      }>(
        `SELECT
           asset.status AS asset_status,
           session.status AS session_status,
           reservation.state AS reservation_state,
           object.status AS object_status,
           object.write_hold_until AS object_hold,
           object.reserved_bytes::text AS object_reserved
         FROM asset_upload_sessions AS session
         JOIN assets AS asset ON asset.id = session.asset_id
         JOIN asset_quota_reservations AS reservation
           ON reservation.session_id = session.id
         JOIN asset_objects AS object ON object.asset_id = asset.id
         WHERE session.id = $1`,
        [sessionId],
      );
      const hold = state.rows[0]!.object_hold;
      expect(hold).toBeInstanceOf(Date);
      expect(hold!.getTime()).toBeLessThanOrEqual(Date.now());
      const { object_hold: _hold, ...rest } = state.rows[0]!;
      expect(rest).toEqual({
        asset_status: "failed",
        object_reserved: "24",
        object_status: "deleted",
        reservation_state: "released",
        session_status: "aborted",
      });
    });
  });

  it("expires abandoned single-PUT upload sessions during maintenance, respects writer holds, and settles quota once", async () => {
    const assetId = "92000000-0000-4000-8000-000000000091";
    const sessionId = "92000000-0000-4000-8000-000000000092";
    const key = `staging/${organizationId}/${assetId}/single-expired.png`;

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            status)
         VALUES ($1, $2, $4, $3, 'image', 'Automation integration single expired',
                 'pending_upload')`,
        [assetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_upload_sessions
           (id, org_id, asset_id, uploaded_by, strategy, status,
            content_type, file_size, object_key, expires_at)
         VALUES ($1, $2, $3, $4, 'single', 'created',
                 'image/png', 32, $5, now() - INTERVAL '2 hours')`,
        [sessionId, organizationId, assetId, userId, key],
      );
      await client.query(
        `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
         VALUES ($1, $2, 32)`,
        [sessionId, organizationId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, content_type,
            status, write_hold_until)
         VALUES ($1, $2, $3, 'staging', $4, 'image/png', 'writing',
                 now() + INTERVAL '30 minutes')`,
        [organizationId, assetId, seededAlphaProfileId, key],
      );
    });

    const harness = objectStoreHarness();
    const processor = assetJobProcessor(env, harness.storage);

    const sweep1 = await Effect.runPromise(processor.runMaintenance);
    expect(sweep1).toMatchObject({
      cleanup_errors: 0,
      expired_sessions: 1,
    });

    await runSystemTransaction(env, async (client) => {
      const state = await client.query<{
        asset_status: string;
        failure_code: string | null;
        object_reserved: string | null;
        object_status: string;
        reservation_state: string;
        session_status: string;
      }>(
        `SELECT
           asset.status AS asset_status,
           asset.failure_code AS failure_code,
           session.status AS session_status,
           reservation.state AS reservation_state,
           object.status AS object_status,
           object.reserved_bytes::text AS object_reserved
         FROM asset_upload_sessions AS session
         JOIN assets AS asset ON asset.id = session.asset_id
         JOIN asset_quota_reservations AS reservation
           ON reservation.session_id = session.id
         JOIN asset_objects AS object ON object.asset_id = asset.id
         WHERE session.id = $1`,
        [sessionId],
      );
      expect(state.rows[0]).toEqual({
        asset_status: "failed",
        failure_code: "upload_session_expired",
        object_reserved: "32",
        object_status: "deleting",
        reservation_state: "released",
        session_status: "expired",
      });
    });

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE asset_objects
         SET write_hold_until = now() - INTERVAL '1 minute',
             updated_at = now()
         WHERE asset_id = $1 AND kind = 'staging'`,
        [assetId],
      );
    });

    const sweep2 = await Effect.runPromise(processor.runMaintenance);
    expect(sweep2).toMatchObject({
      cleanup_errors: 0,
    });

    await runSystemTransaction(env, async (client) => {
      const row = await client.query<{ status: string }>(
        `SELECT status FROM asset_objects WHERE asset_id = $1 AND kind = 'staging'`,
        [assetId],
      );
      expect(row.rows[0]?.status).toBe("deleted");
    });

    const sweep3 = await Effect.runPromise(processor.runMaintenance);
    expect(sweep3).toMatchObject({
      cleanup_errors: 0,
    });
  });

  it("recomputes an engine verdict whose staged bytes the Worker deleted instead of replaying it", async () => {
    const assetId = "92000000-0000-4000-8000-000000000094";
    const eventId = "automation-integration-replay-deleted-output";
    const retryEventId = "automation-integration-replay-deleted-output-retry";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration replay deleted output",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");

    harness.bodies.delete(processingKey);
    harness.types.delete(processingKey);
    harness.bodies.delete(readyKey);
    harness.types.delete(readyKey);
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE asset_renditions
         SET status = 'processing', object_id = NULL, failure_code = NULL,
             failure_message = NULL, failure_at = NULL, updated_at = now()
         WHERE asset_id = $1 AND profile = $2`,
        [assetId, profile],
      );
      await client.query(
        `DELETE FROM asset_objects
         WHERE asset_id = $1 AND kind = 'rendition' AND status = 'ready'
           AND r2_key <> $2`,
        [assetId, processingKey],
      );
      await client.query(
        `UPDATE asset_objects
         SET bytes = NULL, etag = NULL, sha256 = NULL, content_type = NULL,
             width = NULL, height = NULL, duration_sec = NULL,
             reserved_bytes = $2, status = 'writing',
             write_hold_until = now() + INTERVAL '1 hour', updated_at = now()
         WHERE asset_id = $1 AND r2_key = $3`,
        [assetId, imageReservationCeiling, processingKey],
      );
      await client.query(
        `UPDATE assets SET status = 'processing', updated_at = now()
         WHERE id = $1`,
        [assetId],
      );
    });

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(retryEventId, assetId))),
    ).resolves.toBe("processed");

    expect(harness.bodies.has(processingKey)).toBe(true);
    expect(harness.bodies.has(readyKey)).toBe(true);
    await expect(processingState(assetId, retryEventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("replays the recorded verdict when a stale grant re-created byte-identical output", async () => {
    const assetId = "92000000-0000-4000-8000-000000000095";
    const eventId = "automation-integration-replay-identical-output";
    const retryEventId = "automation-integration-replay-identical-output-retry";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration replay identical output",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");
    const produced = harness.bodies.get(processingKey);
    if (!produced) throw new Error("first run must have staged an output");

    harness.bodies.delete(readyKey);
    harness.types.delete(readyKey);
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE asset_renditions
         SET status = 'processing', object_id = NULL, failure_code = NULL,
             failure_message = NULL, failure_at = NULL, updated_at = now()
         WHERE asset_id = $1 AND profile = $2`,
        [assetId, profile],
      );
      await client.query(
        `DELETE FROM asset_objects
         WHERE asset_id = $1 AND kind = 'rendition' AND status = 'ready'
           AND r2_key <> $2`,
        [assetId, processingKey],
      );
      await client.query(
        `UPDATE asset_objects
         SET bytes = NULL, etag = NULL, sha256 = NULL, content_type = NULL,
             width = NULL, height = NULL, duration_sec = NULL,
             reserved_bytes = $2, status = 'writing',
             write_hold_until = now() + INTERVAL '1 hour', updated_at = now()
         WHERE asset_id = $1 AND r2_key = $3`,
        [assetId, imageReservationCeiling, processingKey],
      );
      await client.query(
        `UPDATE assets SET status = 'processing', updated_at = now()
         WHERE id = $1`,
        [assetId],
      );
    });
    const originalDelete = harness.storage.delete.bind(harness.storage);
    harness.storage.delete = async (key: string) => {
      await originalDelete(key);
      if (key === processingKey) harness.put(processingKey, produced, "image/jpeg");
    };

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(retryEventId, assetId))),
    ).resolves.toBe("processed");

    expect(harness.bodies.get(readyKey)).toEqual(produced);
    await expect(processingState(assetId, retryEventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      status: "ready",
    });
  });

  it("fails permanently when re-created staging bytes carry a different stored digest", async () => {
    const assetId = "92000000-0000-4000-8000-000000000096";
    const eventId = "automation-integration-replay-foreign-output";
    const retryEventId = "automation-integration-replay-foreign-output-retry";
    const profile = "image_auto_4096_long_edge";
    const harness = objectStoreHarness();
    const processor = mediaProcessorNamespace(harness);
    await stagedUploadFixture({
      assetId,
      harness,
      title: "Automation integration replay foreign output",
    });
    const processingKey = `staging/${organizationId}/${assetId}/processing-${profile}`;
    const readyKey = `${organizationId}/${assetId}/rendition-${profile}`;
    const processorJob = assetJobProcessor(processorEnv(processor), harness.storage);

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(eventId, assetId))),
    ).resolves.toBe("processed");
    const produced = harness.bodies.get(processingKey);
    if (!produced) throw new Error("first run must have staged an output");

    const foreign = new Uint8Array(produced.byteLength).fill(0xab);
    harness.bodies.delete(readyKey);
    harness.types.delete(readyKey);

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE asset_renditions
         SET status = 'processing', object_id = NULL, failure_code = NULL,
             failure_message = NULL, failure_at = NULL, updated_at = now()
         WHERE asset_id = $1`,
        [assetId],
      );
      await client.query(
        `DELETE FROM asset_objects
         WHERE asset_id = $1 AND kind = 'rendition' AND status = 'ready'`,
        [assetId],
      );
      await client.query(
        `UPDATE asset_objects
         SET bytes = NULL, etag = NULL, sha256 = NULL, content_type = NULL,
             width = NULL, height = NULL, duration_sec = NULL,
             reserved_bytes = $2, status = 'writing',
             write_hold_until = now() + INTERVAL '1 hour', updated_at = now()
         WHERE asset_id = $1 AND r2_key = $3`,
        [assetId, imageReservationCeiling, processingKey],
      );
      await client.query(
        `UPDATE assets SET status = 'processing', updated_at = now()
         WHERE id = $1`,
        [assetId],
      );
    });
    const originalDelete = harness.storage.delete.bind(harness.storage);
    harness.storage.delete = async (key: string) => {
      await originalDelete(key);
      if (key === processingKey) {
        harness.put(processingKey, foreign, "image/jpeg");
      }
    };

    await expect(
      Effect.runPromise(processorJob.process(outboxMessage(retryEventId, assetId))),
    ).resolves.toBe("processed");

    expect(harness.bodies.has(readyKey)).toBe(false);
    await expect(processingState(assetId, retryEventId)).resolves.toMatchObject({
      event_outcome: "succeeded",
      failure_code: "output_checksum_mismatch",
      status: "failed",
    });
  });

  it("expires a stranded completing single-PUT session and a reservation that never staged an object", async () => {
    const completingAssetId = "92000000-0000-4000-8000-000000000097";
    const completingSessionId = "92000000-0000-4000-8000-000000000098";
    const orphanAssetId = "92000000-0000-4000-8000-000000000099";
    const orphanSessionId = "92000000-0000-4000-8000-00000000009a";
    const completingKey = `staging/${organizationId}/${completingAssetId}/completing.png`;
    const orphanKey = `staging/${organizationId}/${orphanAssetId}/gone.png`;

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            status)
         VALUES ($1, $2, $4, $3, 'image', 'Stranded completing upload',
                 'uploading')`,
        [completingAssetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_upload_sessions
           (id, org_id, asset_id, uploaded_by, strategy, status,
            content_type, file_size, object_key, expires_at, updated_at)
         VALUES ($1, $2, $3, $4, 'single', 'completing',
                 'image/png', 64, $5, now() - INTERVAL '2 hours',
                 now() - INTERVAL '1 hour')`,
        [completingSessionId, organizationId, completingAssetId, userId, completingKey],
      );
      await client.query(
        `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
         VALUES ($1, $2, 64)`,
        [completingSessionId, organizationId],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, content_type,
            status, write_hold_until)
         VALUES ($1, $2, $3, 'staging', $4, 'image/png', 'writing',
                 now() + INTERVAL '30 minutes')`,
        [organizationId, completingAssetId, seededAlphaProfileId, completingKey],
      );
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            status)
         VALUES ($1, $2, $4, $3, 'image', 'Reservation without staging row',
                 'uploading')`,
        [orphanAssetId, organizationId, userId, seededAlphaProfileId],
      );
      await client.query(
        `INSERT INTO asset_upload_sessions
           (id, org_id, asset_id, uploaded_by, strategy, status,
            content_type, file_size, object_key, expires_at)
         VALUES ($1, $2, $3, $4, 'single', 'uploading',
                 'image/png', 96, $5, now() - INTERVAL '2 hours')`,
        [orphanSessionId, organizationId, orphanAssetId, userId, orphanKey],
      );
      await client.query(
        `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
         VALUES ($1, $2, 96)`,
        [orphanSessionId, organizationId],
      );
    });

    const harness = objectStoreHarness();
    const processor = assetJobProcessor(env, harness.storage);
    const sweep = await Effect.runPromise(processor.runMaintenance);
    expect(sweep).toMatchObject({
      cleanup_errors: 0,
      expired_sessions: 2,
    });

    await runSystemTransaction(env, async (client) => {
      const state = await client.query<{
        asset_id: string;
        asset_status: string;
        failure_code: string | null;
        reservation_state: string;
        session_status: string;
      }>(
        `SELECT asset.id AS asset_id, asset.status AS asset_status,
                asset.failure_code AS failure_code,
                session.status AS session_status,
                reservation.state AS reservation_state
         FROM asset_upload_sessions AS session
         JOIN assets AS asset ON asset.id = session.asset_id
         JOIN asset_quota_reservations AS reservation
           ON reservation.session_id = session.id
         WHERE session.id IN ($1, $2)
         ORDER BY asset.id`,
        [completingSessionId, orphanSessionId],
      );
      expect(state.rows).toEqual([
        {
          asset_id: completingAssetId,
          asset_status: "failed",
          failure_code: "upload_session_expired",
          reservation_state: "released",
          session_status: "expired",
        },
        {
          asset_id: orphanAssetId,
          asset_status: "failed",
          failure_code: "upload_session_expired",
          reservation_state: "released",
          session_status: "expired",
        },
      ]);
      const staged = await client.query<{ held: boolean; status: string }>(
        `SELECT status, write_hold_until > now() AS held
         FROM asset_objects
         WHERE asset_id = $1 AND kind = 'staging'`,
        [completingAssetId],
      );
      expect(staged.rows[0]).toMatchObject({
        held: true,
        status: "deleting",
      });
    });
  });

  it("reclaims a superseded original after promotion once holds expire, preserving promoted and rendition bytes with exact quota settlement", async () => {
    const assetId = "92000000-0000-4000-8000-000000000093";
    const legacyKey = `legacy/${organizationId}/${assetId}/original.png`;
    const canonicalKey = `${organizationId}/${assetId}/original`;
    const renditionKey = `${organizationId}/${assetId}/rendition-image_auto_4096_long_edge`;
    const originalBody = png(320, 240);
    const originalBytes = originalBody.byteLength;

    const harness = objectStoreHarness();
    harness.put(legacyKey, originalBody, "image/png");

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `INSERT INTO assets
           (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
            mime_type, file_size, status)
         VALUES ($1, $2, $4, $3, 'image', 'Migrated asset promotion test',
                 'image/png', $5, 'processing')`,
        [assetId, organizationId, userId, seededAlphaProfileId, originalBytes],
      );
      await client.query(
        `INSERT INTO asset_objects
           (org_id, asset_id, brand_profile_id, kind, r2_key, bytes,
            content_type, status, write_hold_until)
         VALUES ($1, $2, $3, 'original', $4, $5, 'image/png', 'ready',
                 now() - INTERVAL '1 hour')`,
        [organizationId, assetId, seededAlphaProfileId, legacyKey, originalBytes],
      );
    });

    const processorNs = mediaProcessorNamespace(harness);
    const processor = assetJobProcessor(processorEnv(processorNs), harness.storage);

    const outcome = await Effect.runPromise(
      processor.process(outboxMessage("migrated-original-test-event", assetId)),
    );
    expect(outcome).toBe("processed");

    const inventoryBefore = await assetInventory(assetId);
    const legacyOriginal = inventoryBefore.find((row) => row.r2_key === legacyKey);
    const promotedOriginal = inventoryBefore.find((row) => row.r2_key === canonicalKey);
    const readyRendition = inventoryBefore.find((row) => row.r2_key === renditionKey);

    expect(legacyOriginal).toMatchObject({
      kind: "original",
      status: "superseded",
    });
    expect(promotedOriginal).toMatchObject({
      kind: "original",
      status: "ready",
    });
    expect(readyRendition).toMatchObject({
      kind: "rendition",
      status: "ready",
    });

    const sweepHoldActive = await Effect.runPromise(processor.runMaintenance);
    expect(sweepHoldActive.cleanup_errors).toBe(0);
    const inventoryDuringHold = await assetInventory(assetId);
    expect(inventoryDuringHold.find((row) => row.r2_key === legacyKey)?.status).toBe("superseded");
    expect(harness.bodies.has(legacyKey)).toBe(true);

    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE asset_objects
         SET write_hold_until = now() - INTERVAL '1 minute',
             updated_at = now()
         WHERE asset_id = $1 AND status = 'superseded'`,
        [assetId],
      );
    });

    const usageBeforeSweep = await chargedObjectBytes(organizationId);

    const sweepHoldElapsed = await Effect.runPromise(processor.runMaintenance);
    expect(sweepHoldElapsed.cleanup_errors).toBe(0);

    const inventoryAfter = await assetInventory(assetId);
    expect(inventoryAfter.find((row) => row.r2_key === legacyKey)?.status).toBe("deleted");
    expect(inventoryAfter.find((row) => row.r2_key === canonicalKey)?.status).toBe("ready");
    expect(inventoryAfter.find((row) => row.r2_key === renditionKey)?.status).toBe("ready");

    expect(harness.bodies.has(legacyKey)).toBe(false);
    expect(harness.bodies.has(canonicalKey)).toBe(true);
    expect(harness.bodies.has(renditionKey)).toBe(true);

    const usageAfterSweep = await chargedObjectBytes(organizationId);
    expect(usageBeforeSweep).toBeGreaterThan(usageAfterSweep);

    const repeatedSweep = await Effect.runPromise(processor.runMaintenance);
    expect(repeatedSweep.cleanup_errors).toBe(0);
    expect(await chargedObjectBytes(organizationId)).toBe(usageAfterSweep);
  });

  it("bounds each cleanup class across two maintenance sweeps", async () => {
    const batchSize = 55;
    const expiredAssetIds = Array.from(
      { length: batchSize },
      (_, index) => `94000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    const expiredSessionIds = Array.from(
      { length: batchSize },
      (_, index) => `95000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    const orphanAssetIds = Array.from(
      { length: batchSize },
      (_, index) => `96000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    const expiredKeys = expiredAssetIds.map(
      (assetId) => `staging/${organizationId}/${assetId}/expired.png`,
    );
    const multipartUploadIds = expiredSessionIds.map((sessionId) => `mp-${sessionId}`);
    const staleWriteAssetId = "97000000-0000-4000-8000-000000000001";
    const terminalSessionAssetId = "97000000-0000-4000-8000-000000000004";
    const stuckAssetId = "97000000-0000-4000-8000-000000000003";
    const terminalSessionId = "97000000-0000-4000-8000-000000000002";
    const staleWriteKey = `staging/${organizationId}/${staleWriteAssetId}/stuck.png`;
    const staleForeignKey = `staging/${organizationId}/${staleWriteAssetId}/foreign.png`;
    const staleSessionKey = `staging/${organizationId}/${terminalSessionAssetId}/session.png`;
    const expiredSupersededKey = `staging/${organizationId}/${staleWriteAssetId}/superseded.png`;

    const pinnedSweepInputs = await runSystemTransaction(env, async (client) => {
      const rows = await client.query<{
        id: string;
        orphan_delete_after: Date | null;
        orphaned_at: Date | null;
      }>(
        `SELECT id, orphaned_at, orphan_delete_after
           FROM assets
           WHERE orphan_delete_after IS NOT NULL
             AND id <> ALL($1::uuid[])`,
        [orphanAssetIds],
      );
      await client.query(
        `UPDATE assets
           SET orphan_delete_after = now() + INTERVAL '30 days',
               updated_at = now()
           WHERE orphan_delete_after IS NOT NULL
             AND id <> ALL($1::uuid[])`,
        [orphanAssetIds],
      );
      await client.query(
        `UPDATE assets
           SET updated_at = now()
           WHERE status IN ('processing', 'deleting')
             AND id <> $1`,
        [stuckAssetId],
      );
      const reconciliationBefore = await client.query<{
        next_reconciliation_at: Date;
        org_id: string;
      }>(
        `SELECT org_id, next_reconciliation_at
           FROM usage_reconciliation_state
           ORDER BY org_id`,
      );
      await client.query(
        `UPDATE usage_reconciliation_state
           SET next_reconciliation_at = now() + INTERVAL '30 days',
               lease_until = NULL`,
      );
      return {
        orphanDeadlines: rows.rows,
        reconciliationDeadlines: reconciliationBefore.rows,
      };
    });
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           SELECT source.id::uuid, $1, $4, $2, 'image', source.title,
                  'pending_upload'
           FROM unnest($3::uuid[], $5::text[]) AS source(id, title)`,
          [
            organizationId,
            userId,
            expiredAssetIds,
            seededAlphaProfileId,
            expiredAssetIds.map((_, index) => `Automation integration cleanup expired ${index}`),
          ],
        );
        await client.query(
          `INSERT INTO asset_upload_sessions
             (id, org_id, asset_id, uploaded_by, strategy, status,
              content_type, file_size, object_key, multipart_upload_id,
              part_size, part_count, max_parallel_parts, expires_at)
           SELECT source.id::uuid, $1, source.asset_id::uuid, $2,
                  'multipart', 'created', 'image/png', 24, source.object_key,
                  source.mp_id, 8388608, 2, 4, now() - INTERVAL '2 hours'
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[])
             AS source(id, asset_id, object_key, mp_id)`,
          [
            organizationId,
            userId,
            expiredSessionIds,
            expiredAssetIds,
            expiredKeys,
            multipartUploadIds,
          ],
        );
        await client.query(
          `INSERT INTO asset_quota_reservations (session_id, org_id, bytes)
           SELECT source.id::uuid, $1, 24
           FROM unnest($2::text[]) AS source(id)`,
          [organizationId, expiredSessionIds],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, status)
           SELECT $1, source.asset_id::uuid, $2, 'staging', source.object_key,
                  'writing'
           FROM unnest($3::text[], $4::text[])
             AS source(asset_id, object_key)`,
          [organizationId, seededAlphaProfileId, expiredAssetIds, expiredKeys],
        );
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status, orphaned_at, orphan_delete_after)
           SELECT source.id::uuid, $1, $4, $2, 'image', source.title,
                  'ready', now() - INTERVAL '8 days',
                  now() - INTERVAL '1 day'
           FROM unnest($3::uuid[], $5::text[]) AS source(id, title)`,
          [
            organizationId,
            userId,
            orphanAssetIds,
            seededAlphaProfileId,
            orphanAssetIds.map((_, index) => `Automation integration cleanup orphan ${index}`),
          ],
        );
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status, failure_code, failure_message, failure_retryable,
              failure_at)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration cleanup stale writes', 'failed',
                   'processing_failed', 'injected old failure', false,
                   now() - INTERVAL '25 hours')`,
          [staleWriteAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, bytes, status,
              updated_at, write_hold_until)
           VALUES ($1, $2, $3, 'staging', $4, 24, 'writing',
                   now() - INTERVAL '2 hours', NULL),
                  ($1, $2, $3, 'rendition', $5, 40, 'writing',
                   now() - INTERVAL '2 hours', NULL),
                  ($1, $2, $3, 'staging', $6, 32, 'superseded',
                   now() - INTERVAL '2 hours',
                   now() - INTERVAL '90 minutes')`,
          [
            organizationId,
            staleWriteAssetId,
            seededAlphaProfileId,
            staleWriteKey,
            staleForeignKey,
            expiredSupersededKey,
          ],
        );
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration cleanup terminal session',
                   'pending_upload')`,
          [terminalSessionAssetId, organizationId, seededAlphaProfileId, userId],
        );
        await client.query(
          `INSERT INTO asset_upload_sessions
             (id, org_id, asset_id, uploaded_by, strategy, status,
              content_type, file_size, object_key, multipart_upload_id,
              part_size, part_count, max_parallel_parts, expires_at,
              completed_at)
           VALUES ($1, $2, $3, $4, 'multipart', 'completed',
                   'image/png', 24, $5, 'mp-terminal-session', 8388608, 2, 4,
                   now() - INTERVAL '5 hours', now() - INTERVAL '6 hours')`,
          [terminalSessionId, organizationId, terminalSessionAssetId, userId, staleSessionKey],
        );
        await client.query(
          `INSERT INTO asset_objects
             (org_id, asset_id, brand_profile_id, kind, r2_key, status)
           VALUES ($1, $2, $3, 'staging', $4, 'writing')`,
          [organizationId, terminalSessionAssetId, seededAlphaProfileId, staleSessionKey],
        );
        await client.query(
          `INSERT INTO assets
             (id, org_id, brand_profile_id, uploaded_by, asset_type, title,
              status, updated_at)
           VALUES ($1, $2, $3, $4, 'image',
                   'Automation integration cleanup stuck', 'processing',
                   now() - INTERVAL '2 hours')`,
          [stuckAssetId, organizationId, seededAlphaProfileId, userId],
        );
      });

      const harness = objectStoreHarness();
      harness.failKeys.add(staleForeignKey);
      const processor = assetJobProcessor(env, harness.storage);
      await expect(Effect.runPromise(processor.runMaintenance)).resolves.toMatchObject({
        cleanup_errors: 1,
        expired_sessions: 50,
        orphan_assets_claimed: 50,
        reconciliation_events: 1,
        stale_writing_objects_deleted: 1,
        terminal_sessions_reclaimed: 1,
        usage_rows: 0,
      });
      expect(harness.multipartAborts).toHaveLength(50);

      await expect(Effect.runPromise(processor.runMaintenance)).resolves.toMatchObject({
        cleanup_errors: 0,
        expired_sessions: 5,
        orphan_assets_claimed: 5,
        reconciliation_events: 0,
        stale_writing_objects_deleted: 0,
        terminal_sessions_reclaimed: 0,
        usage_rows: 0,
      });
      expect(harness.multipartAborts).toHaveLength(55);
      expect(
        vi.mocked(harness.storage.delete).mock.calls.filter((call) => call[0] === staleForeignKey),
      ).toHaveLength(3);

      await runSystemTransaction(env, async (client) => {
        const state = await client.query<{
          aborted_sessions: string;
          claimed_orphans: string;
          created_sessions: string;
          deleting_objects: string;
          recovery_events: string;
          stuck_failed_delete: string;
          superseded_staging_status: string;
          terminal_staging_status: string;
        }>(
          `SELECT
             (SELECT count(*)::text FROM asset_upload_sessions AS session
              JOIN assets AS asset ON asset.id = session.asset_id
              WHERE asset.title LIKE 'Automation integration cleanup expired %'
                AND session.status = 'aborted') AS aborted_sessions,
             (SELECT count(*)::text FROM asset_upload_sessions AS session
              JOIN assets AS asset ON asset.id = session.asset_id
              WHERE asset.title LIKE 'Automation integration cleanup expired %'
                AND session.status = 'created') AS created_sessions,
             (SELECT count(*)::text FROM assets
              WHERE title LIKE 'Automation integration cleanup orphan %'
                AND status = 'deleting') AS claimed_orphans,
             (SELECT count(*)::text FROM asset_objects AS object
              JOIN assets AS asset ON asset.id = object.asset_id
              WHERE asset.title LIKE 'Automation integration cleanup expired %'
                AND object.status = 'deleting') AS deleting_objects,
             (SELECT count(*)::text FROM outbox_events
              WHERE org_id = $1
                AND dedupe_key LIKE 'asset:%:lifecycle-recovery:%')
               AS recovery_events,
             (SELECT object.status FROM asset_objects AS object
              WHERE object.r2_key = $2) AS stuck_failed_delete,
             (SELECT object.status FROM asset_objects AS object
              WHERE object.r2_key = $3) AS terminal_staging_status,
             (SELECT object.status FROM asset_objects AS object
              WHERE object.r2_key = $4) AS superseded_staging_status`,
          [organizationId, staleForeignKey, staleSessionKey, expiredSupersededKey],
        );
        expect(state.rows[0]).toEqual({
          aborted_sessions: "55",
          claimed_orphans: "55",
          created_sessions: "0",
          deleting_objects: "0",
          recovery_events: "1",
          stuck_failed_delete: "deleting",
          superseded_staging_status: "deleted",
          terminal_staging_status: "deleted",
        });
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        for (const row of pinnedSweepInputs.orphanDeadlines) {
          await client.query(
            `UPDATE assets
             SET orphaned_at = $2, orphan_delete_after = $3, updated_at = now()
             WHERE id = $1`,
            [row.id, row.orphaned_at, row.orphan_delete_after],
          );
        }
        for (const row of pinnedSweepInputs.reconciliationDeadlines) {
          await client.query(
            `UPDATE usage_reconciliation_state
             SET next_reconciliation_at = $2::timestamptz,
                 lease_until = NULL
             WHERE org_id = $1`,
            [row.org_id, row.next_reconciliation_at],
          );
        }
        await client.query(
          `DELETE FROM outbox_events
           WHERE org_id = $1
             AND dedupe_key LIKE 'asset:%:lifecycle-recovery:%'`,
          [organizationId],
        );
      });
    }
  });

  it("reconciles bounded current-period usage and audits only corrections", async () => {
    const now = new Date("2026-07-19T14:00:00.000Z");
    const period = "2026-07";
    const original = await runSystemTransaction(env, async (client) => {
      const usage = await client.query<{
        api_calls: string;
        distributions: string;
        storage_bytes: string;
        uploads: string;
      }>(
        `SELECT uploads::text, distributions::text, api_calls::text,
                storage_bytes::text
         FROM usage_records WHERE org_id = $1 AND period = $2`,
        [organizationId, period],
      );
      await client.query(
        `INSERT INTO usage_records
           (org_id, period, uploads, distributions, storage_bytes)
         VALUES ($1, $2, 900, 901, 902)
         ON CONFLICT (org_id, period) DO UPDATE
         SET uploads = 900, distributions = 901, storage_bytes = 902`,
        [organizationId, period],
      );
      await client.query(
        `UPDATE usage_reconciliation_state
         SET next_reconciliation_at = $2::timestamptz - INTERVAL '1 minute',
             lease_until = NULL
         WHERE org_id = $1`,
        [organizationId, now],
      );
      await client.query("DELETE FROM usage_corrections WHERE org_id = $1 AND period = $2", [
        organizationId,
        period,
      ]);
      return usage.rows[0];
    });

    const first = await Effect.runPromise(reconcileDueUsageEffect(env, { batchLimit: 100, now }));
    expect(first.failed).toBe(0);
    expect(first.reconciled).toBeGreaterThanOrEqual(1);
    expect(first.corrected).toBeGreaterThanOrEqual(1);

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        correction_count: string;
        evidence: { source: string };
        prior_usage: {
          distributions: number;
          storage_bytes: number;
          uploads: number;
        };
        reconciled_usage: {
          distributions: number;
          storage_bytes: number;
          uploads: number;
        };
        usage: {
          distributions: number;
          storage_bytes: number;
          uploads: number;
        };
      }>(
        `SELECT
           correction.prior_usage,
           correction.reconciled_usage,
           correction.evidence,
           jsonb_build_object(
             'uploads', usage.uploads,
             'distributions', usage.distributions,
             'storage_bytes', usage.storage_bytes
           ) AS usage,
           COUNT(*) OVER ()::text AS correction_count
         FROM usage_corrections AS correction
         JOIN usage_records AS usage
           ON usage.org_id = correction.org_id
          AND usage.period = correction.period
         WHERE correction.org_id = $1 AND correction.period = $2`,
        [organizationId, period],
      );
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toMatchObject({
        correction_count: "1",
        evidence: { source: "domain_rows_and_r2_verified_metadata" },
        prior_usage: {
          distributions: 901,
          storage_bytes: 902,
          uploads: 900,
        },
      });
      expect(result.rows[0]?.reconciled_usage).toMatchObject(result.rows[0]!.usage);
      await client.query(
        `UPDATE usage_reconciliation_state
         SET next_reconciliation_at = $2::timestamptz - INTERVAL '1 minute',
             lease_until = NULL
         WHERE org_id = $1`,
        [organizationId, now],
      );
    });

    const second = await Effect.runPromise(reconcileDueUsageEffect(env, { batchLimit: 100, now }));
    expect(second.failed).toBe(0);
    expect(second.corrected).toBe(0);
    await runSystemTransaction(env, async (client) => {
      const corrections = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM usage_corrections
         WHERE org_id = $1 AND period = $2`,
        [organizationId, period],
      );
      expect(corrections.rows[0]?.count).toBe("1");
      if (original) {
        await client.query(
          `UPDATE usage_records
           SET uploads = $3, distributions = $4, api_calls = $5,
               storage_bytes = $6
           WHERE org_id = $1 AND period = $2`,
          [
            organizationId,
            period,
            original.uploads,
            original.distributions,
            original.api_calls,
            original.storage_bytes,
          ],
        );
      } else {
        await client.query("DELETE FROM usage_records WHERE org_id = $1 AND period = $2", [
          organizationId,
          period,
        ]);
      }
      await client.query("DELETE FROM usage_corrections WHERE org_id = $1 AND period = $2", [
        organizationId,
        period,
      ]);
    });
  });

  it("reconciles the usage-period distribution count from bounded created_at windows", async () => {
    const now = new Date("2026-07-19T14:00:00.000Z");
    const period = "2026-07";
    const orgId = "b6000000-0000-4000-8000-000000000001";
    const profileId = "b8000000-0000-4000-8000-000000000001";
    const windowAssetId = "b8000000-0000-4000-8000-000000000002";
    const windowAccountId = "b8000000-0000-4000-8000-000000000003";
    const distributionIds = Array.from(
      { length: 5 },
      (_, index) => `b7000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    const postIds = distributionIds.map(
      (_, index) => `b9000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query(
          `INSERT INTO organizations (id, name, slug)
           VALUES ($1, 'Usage Window Studio', 'usage-window-studio')`,
          [orgId],
        );
        await client.query(
          `INSERT INTO brand_profiles (id, org_id, name, color)
           VALUES ($1, $2, 'Usage Window Brand', '#1d4ed8')`,
          [profileId, orgId],
        );
        await client.query(
          `INSERT INTO assets (id, org_id, brand_profile_id, title)
           VALUES ($1, $2, $3, 'Usage window asset')`,
          [windowAssetId, orgId, profileId],
        );
        await client.query(
          `INSERT INTO platform_accounts
             (id, org_id, brand_profile_id, platform, platform_user_id,
              access_token)
           VALUES ($1, $2, $3, 'youtube', 'usage-window-yt', 'tok')`,
          [windowAccountId, orgId, profileId],
        );
        const createdAts = [
          "2026-06-30T23:59:59Z",
          "2026-07-01T00:00:00Z",
          "2026-07-16T12:00:00Z",
          "2026-07-31T23:59:59Z",
          "2026-08-01T00:00:00Z",
        ];
        for (const [index, id] of distributionIds.entries()) {
          await seedDistributionPost(client, {
            assetIds: [windowAssetId],
            brandProfileId: profileId,
            orgId,
            postId: postIds[index]!,
            target: { platformAccountId: windowAccountId },
          });
          await client.query(
            `INSERT INTO distributions
               (id, org_id, brand_profile_id, post_id, platform_account_id,
                platform, status, created_at)
             VALUES ($1, $2, $3, $4, $5, 'youtube', 'published',
                     $6::timestamptz)`,
            [id, orgId, profileId, postIds[index], windowAccountId, createdAts[index]],
          );
        }
        await client.query(
          `INSERT INTO usage_reconciliation_state
             (org_id, next_reconciliation_at)
           VALUES ($1, $2::timestamptz - INTERVAL '1 minute')
           ON CONFLICT (org_id) DO UPDATE
           SET next_reconciliation_at = EXCLUDED.next_reconciliation_at,
               lease_until = NULL`,
          [orgId, now],
        );
      });

      const result = await Effect.runPromise(reconcileDueUsageEffect(env, { batchLimit: 100, now }));
      expect(result.failed).toBe(0);
      expect(result.reconciled).toBeGreaterThanOrEqual(1);

      await runSystemTransaction(env, async (client) => {
        const usage = await client.query<{ distributions: string }>(
          `SELECT distributions::text FROM usage_records
           WHERE org_id = $1 AND period = $2`,
          [orgId, period],
        );
        expect(usage.rows[0]?.distributions).toBe("3");

        const corrections = await client.query<{
          reconciled_usage: { distributions: number };
        }>(
          `SELECT reconciled_usage FROM usage_corrections
           WHERE org_id = $1 AND period = $2`,
          [orgId, period],
        );
        expect(corrections.rows).toHaveLength(1);
        expect(corrections.rows[0]?.reconciled_usage.distributions).toBe(3);
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query("DELETE FROM organizations WHERE id = $1", [orgId]);
      });
    }
  });

  it("queues a missed due schedule exactly once across repeated scans", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, scheduled_at)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'scheduled', now() - INTERVAL '1 day'
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });

    await expect(enqueueFixtureDistributions()).resolves.toBe(1);
    await expect(enqueueFixtureDistributions()).resolves.toBe(0);
    await expect(runRelay(env, 100)).resolves.toMatchObject({
      failed: 0,
      published: expect.any(Number),
    });

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        count: string;
        created_at: Date;
        payload: Record<string, unknown>;
        published_at: Date;
        scheduled_at: Date;
        status: string;
      }>(
        `SELECT distribution.status,
                distribution.scheduled_at,
                event.created_at,
                event.published_at,
                (SELECT COUNT(*)::text
                 FROM outbox_events
                 WHERE aggregate_id = distribution.id
                   AND topic = 'distribution.publish.requested') AS count,
                (SELECT payload
                 FROM outbox_events
                 WHERE aggregate_id = distribution.id
                   AND topic = 'distribution.publish.requested'
         LIMIT 1) AS payload
         FROM distributions AS distribution
         JOIN outbox_events AS event
           ON event.aggregate_id = distribution.id
          AND event.topic = 'distribution.publish.requested'
         WHERE distribution.id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toMatchObject({
        count: "1",
        payload: { distribution_id: distributionId, version: 1 },
        status: "queued",
      });
      const row = result.rows[0]!;
      expect(row.published_at).toBeInstanceOf(Date);
      const queueStartDelayMs = row.published_at.getTime() - row.created_at.getTime();
      const scheduledPublishingGapMs = row.published_at.getTime() - row.scheduled_at.getTime();
      expect(queueStartDelayMs).toBeGreaterThanOrEqual(0);
      expect(scheduledPublishingGapMs).toBeGreaterThanOrEqual(0);
      process.stdout.write(
        `automation_schedule_baseline ${JSON.stringify({
          queue_start_delay_ms: queueStartDelayMs,
          scheduled_publishing_gap_ms: scheduledPublishingGapMs,
        })}\n`,
      );
    });
  });

  it("claims a mixed due page with distinct source-specific outbox events", async () => {
    const scheduledId = "93000000-0000-4000-8000-000000000031";
    const retryId = "93000000-0000-4000-8000-000000000032";
    const awaitingId = "93000000-0000-4000-8000-000000000033";
    const reconciliationId = "93000000-0000-4000-8000-000000000034";
    const stalledId = "93000000-0000-4000-8000-000000000051";
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
          automationDistributionFixtureIds,
        ]);
        for (const distributionId of [
          scheduledId,
          retryId,
          awaitingId,
          reconciliationId,
          stalledId,
        ]) {
          await seedDistributionPost(client, {
            postId: postIdForDistribution(distributionId),
            target: { platformAccountId: seededYouTubeAccountId },
          });
        }
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status, scheduled_at, attempt_count, next_attempt_at,
              failure_code, failure_retryable, error_message,
              reconciliation_attempt_count, updated_at)
           VALUES
             ($1, $6, $7,
              $8,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() - INTERVAL '4 minutes', 0,
              NULL, NULL, NULL, NULL, 0, now() - INTERVAL '4 minutes'),
             ($2, $6, $7,
              $9,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'failed', NULL, 2,
              now() - INTERVAL '3 minutes', 'rate_limited', true, 'retry me', 0,
              now() - INTERVAL '3 minutes'),
             ($3, $6, $7,
              $10,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'awaiting_provider', NULL, 1,
              now() - INTERVAL '2 minutes', NULL, NULL, NULL, 1,
              now() - INTERVAL '2 minutes'),
             ($4, $6, $7,
              $11,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'needs_reconciliation', NULL, 3,
              now() - INTERVAL '1 minute', NULL, NULL, NULL, 4,
              now() - INTERVAL '1 minute'),
             ($5, $6, $7,
              $12,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'processing', NULL, 1,
              NULL, NULL, NULL, NULL, 0,
              now() - INTERVAL '6 minutes')`,
          [
            scheduledId,
            retryId,
            awaitingId,
            reconciliationId,
            stalledId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(scheduledId),
            postIdForDistribution(retryId),
            postIdForDistribution(awaitingId),
            postIdForDistribution(reconciliationId),
            postIdForDistribution(stalledId),
          ],
        );
      });

      await expect(enqueueFixtureDistributions(5)).resolves.toBe(5);
      await expect(enqueueFixtureDistributions(5)).resolves.toBe(0);

      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          dedupe_key: string;
          failure_code: string | null;
          failure_retryable: boolean | null;
          id: string;
          next_attempt_at: Date | null;
          payload: Record<string, unknown>;
          status: string;
          topic: string;
        }>(
          `SELECT distribution.id, distribution.status,
                  distribution.next_attempt_at, distribution.failure_code,
                  distribution.failure_retryable, event.topic,
                  event.dedupe_key, event.payload
           FROM distributions AS distribution
           JOIN outbox_events AS event
             ON event.aggregate_id = distribution.id
           WHERE distribution.id IN ($1, $2, $3, $4, $5)
           ORDER BY distribution.id`,
          [scheduledId, retryId, awaitingId, reconciliationId, stalledId],
        );
        expect(result.rows).toEqual([
          {
            dedupe_key: `distribution:${scheduledId}:publish`,
            failure_code: null,
            failure_retryable: null,
            id: scheduledId,
            next_attempt_at: null,
            payload: { distribution_id: scheduledId, version: 1 },
            status: "queued",
            topic: "distribution.publish.requested",
          },
          {
            dedupe_key: `distribution:${retryId}:automatic-retry:3`,
            failure_code: null,
            failure_retryable: null,
            id: retryId,
            next_attempt_at: null,
            payload: { distribution_id: retryId, version: 1 },
            status: "queued",
            topic: "distribution.publish.requested",
          },
          {
            dedupe_key: `distribution:${awaitingId}:reconcile:2`,
            failure_code: null,
            failure_retryable: null,
            id: awaitingId,
            next_attempt_at: null,
            payload: { distribution_id: awaitingId, version: 1 },
            status: "awaiting_provider",
            topic: "distribution.reconcile.requested",
          },
          {
            dedupe_key: `distribution:${reconciliationId}:reconcile:5`,
            failure_code: null,
            failure_retryable: null,
            id: reconciliationId,
            next_attempt_at: null,
            payload: { distribution_id: reconciliationId, version: 1 },
            status: "needs_reconciliation",
            topic: "distribution.reconcile.requested",
          },
          {
            dedupe_key: `distribution:${stalledId}:reconcile:1`,
            failure_code: "provider_outcome_ambiguous",
            failure_retryable: false,
            id: stalledId,
            next_attempt_at: null,
            payload: { distribution_id: stalledId, version: 1 },
            status: "needs_reconciliation",
            topic: "distribution.reconcile.requested",
          },
        ]);
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id IN ($1, $2, $3, $4, $5)`, [
          scheduledId,
          retryId,
          awaitingId,
          reconciliationId,
          stalledId,
        ]);
        await client.query(`DELETE FROM distributions WHERE id IN ($1, $2, $3, $4, $5)`, [
          scheduledId,
          retryId,
          awaitingId,
          reconciliationId,
          stalledId,
        ]);
      });
    }
  });

  it("claims stalled processing distributions beyond the grace period while protecting active ones", async () => {
    const stalledId = "93000000-0000-4000-8000-000000000052";
    const activeId = "93000000-0000-4000-8000-000000000053";
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
          automationDistributionFixtureIds,
        ]);
        for (const distributionId of [stalledId, activeId]) {
          await seedDistributionPost(client, {
            postId: postIdForDistribution(distributionId),
            target: { platformAccountId: seededYouTubeAccountId },
          });
        }
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status, attempt_count, updated_at)
           VALUES
             ($1, $3, $4, $5,
              '50000000-0000-4000-8000-000000000001', 'youtube', 'processing',
              1, now() - INTERVAL '6 minutes'),
             ($2, $3, $4, $6,
              '50000000-0000-4000-8000-000000000001', 'youtube', 'processing',
              1, now() - INTERVAL '1 minute')`,
          [
            stalledId,
            activeId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(stalledId),
            postIdForDistribution(activeId),
          ],
        );
      });

      await expect(enqueueFixtureDistributions(10)).resolves.toBe(1);

      await runSystemTransaction(env, async (client) => {
        const distributions = await client.query<{
          id: string;
          status: string;
        }>(`SELECT id, status FROM distributions WHERE id IN ($1, $2) ORDER BY id`, [
          stalledId,
          activeId,
        ]);
        expect(distributions.rows).toEqual([
          { id: stalledId, status: "needs_reconciliation" },
          { id: activeId, status: "processing" },
        ]);

        const events = await client.query<{
          aggregate_id: string;
          dedupe_key: string;
          topic: string;
        }>(
          `SELECT aggregate_id, dedupe_key, topic FROM outbox_events WHERE aggregate_id IN ($1, $2)`,
          [stalledId, activeId],
        );
        expect(events.rows).toEqual([
          {
            aggregate_id: stalledId,
            dedupe_key: `distribution:${stalledId}:reconcile:1`,
            topic: "distribution.reconcile.requested",
          },
        ]);
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id IN ($1, $2)`, [
          stalledId,
          activeId,
        ]);
        await client.query(`DELETE FROM distributions WHERE id IN ($1, $2)`, [stalledId, activeId]);
      });
    }
  });

  it("recovers a stalled distribution after a queue handler crash without DLQ intervention", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000054";
    const initialEventId = "automation-integration-stalled-initial";
    const retryEventId = "automation-integration-stalled-retry";
    try {
      await runSystemTransaction(env, async (client) => {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status)
           VALUES (
             $1, $2, $3,
             $4,
             '50000000-0000-4000-8000-000000000001',
             'youtube', 'queued'
           )`,
          [
            distributionId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(distributionId),
          ],
        );
      });

      let transactionCalls = 0;
      const failingOutcomeTransaction: typeof withSystemTransactionEffect = <A, E, R>(
        automationEnv: AutomationEnv,
        operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
      ) => {
        transactionCalls += 1;
        if (transactionCalls === 2) {
          return Effect.die(new Error("unhandled queue worker crash"));
        }
        return withSystemTransactionEffect(automationEnv, operation);
      };

      const initialMessage = {
        ...outboxMessage(initialEventId, distributionId, "distribution.publish.requested"),
        payload: { distribution_id: distributionId },
      } as const;

      const syncRegistry = youtubeRegistry(
        vi.fn(async () => ({
          outcome: "confirmed_success" as const,
          providerOperationId: "initial-op-1",
          providerPostId: "initial-post-1",
          providerUrl: "https://provider.example/posts/initial-1",
        })),
      );
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(env, initialMessage, {
              decryptToken: async (stored) => `decrypted:${stored}`,
              mediaFor: async (request: { contentType: string; fileSize: number }) => ({
                contentType: request.contentType,
                fileSize: request.fileSize,
                mode: "remote_ingest" as const,
                url: "https://r2.example/signed-object?signature=private",
              }),
              providerRegistry: syncRegistry,
              transaction: failingOutcomeTransaction,
            }),
            integrationJobLayer(env, syncRegistry),
          ),
        ),
      ).rejects.toThrow("unhandled queue worker crash");

      await runSystemTransaction(env, async (client) => {
        const row = await client.query<{
          status: string;
          attempt_count: number;
        }>("SELECT status, attempt_count FROM distributions WHERE id = $1", [distributionId]);
        expect(row.rows[0]).toEqual({ attempt_count: 1, status: "processing" });
      });

      await expect(enqueueFixtureDistributions()).resolves.toBe(0);

      await runSystemTransaction(env, (client) =>
        client.query(
          "UPDATE distributions SET updated_at = now() - INTERVAL '6 minutes' WHERE id = $1",
          [distributionId],
        ),
      );

      await expect(enqueueFixtureDistributions()).resolves.toBe(1);

      await runSystemTransaction(env, async (client) => {
        const row = await client.query<{
          failure_code: string | null;
          status: string;
        }>("SELECT status, failure_code FROM distributions WHERE id = $1", [distributionId]);
        expect(row.rows[0]).toEqual({
          failure_code: "provider_outcome_ambiguous",
          status: "needs_reconciliation",
        });
        const events = await client.query<{
          dedupe_key: string;
          topic: string;
        }>(
          `SELECT dedupe_key, topic FROM outbox_events
           WHERE aggregate_id = $1`,
          [distributionId],
        );
        expect(events.rows).toEqual([
          {
            dedupe_key: `distribution:${distributionId}:reconcile:1`,
            topic: "distribution.reconcile.requested",
          },
        ]);
      });

      await runSystemTransaction(env, (client) =>
        client.query(
          `DELETE FROM outbox_events
           WHERE state IN ('pending', 'failed', 'leased') AND aggregate_id <> $1`,
          [distributionId],
        ),
      );
      send.mockClear();
      youtubePublishSend.mockClear();
      await expect(runRelay(env, 10)).resolves.toMatchObject({
        failed: 0,
        published: 1,
      });

      const lookupPublication = vi.fn(async () => ({
        state: "not_found" as const,
      }));
      const republish = vi.fn(async () => ({
        outcome: "confirmed_success" as const,
        providerOperationId: "must-not-run",
        providerPostId: "must-not-run",
      }));

      const reconcileMessage = {
        ...outboxMessage(retryEventId, distributionId, "distribution.reconcile.requested"),
        payload: { distribution_id: distributionId },
      } as const;

      const syncRegistry2 = youtubeRegistry(republish, undefined, lookupPublication);
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(env, reconcileMessage, {
              decryptToken: async (stored) => `decrypted:${stored}`,
              providerRegistry: syncRegistry2,
            }),
            integrationJobLayer(env, syncRegistry2),
          ),
        ),
      ).resolves.toBe("processed");

      expect(republish).not.toHaveBeenCalled();
      expect(lookupPublication).not.toHaveBeenCalled();
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          attempt_count: number;
          failure_code: string | null;
          failure_retryable: boolean | null;
          next_attempt_at: Date | null;
          status: string;
        }>(
          `SELECT status, attempt_count, failure_code, failure_retryable,
                  next_attempt_at
           FROM distributions WHERE id = $1`,
          [distributionId],
        );
        expect(result.rows[0]).toEqual({
          attempt_count: 1,
          failure_code: "provider_lookup_evidence_unavailable",
          failure_retryable: false,
          next_attempt_at: null,
          status: "failed",
        });
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id = $1`, [distributionId]);
        await client.query(`DELETE FROM provider_operations WHERE distribution_id = $1`, [
          distributionId,
        ]);
        await client.query(`DELETE FROM async_job_events WHERE event_key IN ($1, $2)`, [
          `outbox:${initialEventId}`,
          `outbox:${retryEventId}`,
        ]);
        await client.query(`DELETE FROM distributions WHERE id = $1`, [distributionId]);
      });
    }
  });

  it("makes reschedule and due-claim outcomes mutually exclusive", async () => {
    const rescheduleWinsId = "93000000-0000-4000-8000-000000000002";
    const claimWinsId = "93000000-0000-4000-8000-000000000003";
    await runSystemTransaction(env, async (client) => {
      await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
        automationDistributionFixtureIds,
      ]);
      for (const distributionId of [rescheduleWinsId, claimWinsId]) {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
      }
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, scheduled_at)
         VALUES
           ($1, $3, $4,
            $5,
            '50000000-0000-4000-8000-000000000001',
            'youtube', 'scheduled', now() - INTERVAL '1 minute'),
           ($2, $3, $4,
            $6,
            '50000000-0000-4000-8000-000000000001',
            'youtube', 'scheduled', now() - INTERVAL '1 minute')`,
        [
          rescheduleWinsId,
          claimWinsId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(rescheduleWinsId),
          postIdForDistribution(claimWinsId),
        ],
      );
    });

    const rescheduled = await runSystemTransaction(env, (client) =>
      client.query(
        `UPDATE distributions
         SET scheduled_at = now() + INTERVAL '1 day', updated_at = now()
         WHERE id = $1 AND status = 'scheduled'
         RETURNING id`,
        [rescheduleWinsId],
      ),
    );
    expect(rescheduled.rowCount).toBe(1);

    await expect(enqueueFixtureDistributions()).resolves.toBe(1);

    const staleReschedule = await runSystemTransaction(env, (client) =>
      client.query(
        `UPDATE distributions
         SET scheduled_at = now() + INTERVAL '2 days', updated_at = now()
         WHERE id = $1 AND status = 'scheduled'
         RETURNING id`,
        [claimWinsId],
      ),
    );
    expect(staleReschedule.rowCount).toBe(0);

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        id: string;
        outbox_count: string;
        status: string;
      }>(
        `SELECT distribution.id,
                distribution.status,
                COUNT(event.id)::text AS outbox_count
         FROM distributions AS distribution
         LEFT JOIN outbox_events AS event
           ON event.aggregate_id = distribution.id
          AND event.topic = 'distribution.publish.requested'
         WHERE distribution.id IN ($1, $2)
         GROUP BY distribution.id, distribution.status
         ORDER BY distribution.id`,
        [rescheduleWinsId, claimWinsId],
      );
      expect(result.rows).toEqual([
        {
          id: rescheduleWinsId,
          outbox_count: "0",
          status: "scheduled",
        },
        { id: claimWinsId, outbox_count: "1", status: "queued" },
      ]);
    });
  });

  it("arms within-horizon and overdue lost distributions, leaving beyond-horizon work for a later sweep", async () => {
    const withinHorizonId = "93000000-0000-4000-8000-000000000061";
    const overdueLostId = "93000000-0000-4000-8000-000000000062";
    const activePendingId = "93000000-0000-4000-8000-000000000063";
    const activeLeasedId = "93000000-0000-4000-8000-000000000064";
    const futureProtectedId = "93000000-0000-4000-8000-000000000065";
    const beyondHorizonId = "93000000-0000-4000-8000-000000000066";
    const testIds = [
      withinHorizonId,
      overdueLostId,
      activePendingId,
      activeLeasedId,
      futureProtectedId,
      beyondHorizonId,
    ];

    try {
      await runSystemTransaction(env, async (client) => {
        for (const distributionId of testIds) {
          await seedDistributionPost(client, {
            postId: postIdForDistribution(distributionId),
            target: { platformAccountId: seededYouTubeAccountId },
          });
        }
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status, scheduled_at, updated_at)
           VALUES
             ($1, $6, $7,
              $8,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() + INTERVAL '12 hours', now()),
             ($2, $6, $7,
              $9,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() - INTERVAL '10 minutes', now() - INTERVAL '10 minutes'),
             ($3, $6, $7,
              $10,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() - INTERVAL '10 minutes', now() - INTERVAL '10 minutes'),
             ($4, $6, $7,
              $11,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() - INTERVAL '10 minutes', now() - INTERVAL '10 minutes'),
             ($5, $6, $7,
              $12,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() + INTERVAL '2 hours', now()),
             ($13, $6, $7,
              $14,
              '50000000-0000-4000-8000-000000000001',
              'youtube', 'scheduled', now() + INTERVAL '25 hours', now())`,
          [
            withinHorizonId,
            overdueLostId,
            activePendingId,
            activeLeasedId,
            futureProtectedId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(withinHorizonId),
            postIdForDistribution(overdueLostId),
            postIdForDistribution(activePendingId),
            postIdForDistribution(activeLeasedId),
            postIdForDistribution(futureProtectedId),
            beyondHorizonId,
            postIdForDistribution(beyondHorizonId),
          ],
        );

        await client.query(
          `INSERT INTO outbox_events
             (org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload, state, published_at)
           VALUES
             ($2, 'distribution.publish.requested', 'distribution', $1,
              (SELECT concat('distribution:', id::text, ':distribution.publish.requested:at:', floor(extract(epoch from scheduled_at) * 1000)::bigint::text) FROM distributions WHERE id = $1),
              jsonb_build_object('distribution_id', $1, 'version', 1),
              'published', now() - INTERVAL '10 minutes')`,
          [overdueLostId, organizationId],
        );
        await client.query(
          `INSERT INTO outbox_events
             (org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload, state)
           VALUES
             ($2, 'distribution.publish.requested', 'distribution', $1,
              (SELECT concat('distribution:', id::text, ':distribution.publish.requested:at:', floor(extract(epoch from scheduled_at) * 1000)::bigint::text) FROM distributions WHERE id = $1),
              jsonb_build_object('distribution_id', $1, 'version', 1),
              'pending')`,
          [activePendingId, organizationId],
        );
        await client.query(
          `INSERT INTO outbox_events
             (org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload, state)
           VALUES
             ($2, 'distribution.publish.requested', 'distribution', $1,
              (SELECT concat('distribution:', id::text, ':distribution.publish.requested:at:', floor(extract(epoch from scheduled_at) * 1000)::bigint::text) FROM distributions WHERE id = $1),
              jsonb_build_object('distribution_id', $1, 'version', 1),
              'leased')`,
          [activeLeasedId, organizationId],
        );
        await client.query(
          `INSERT INTO outbox_events
             (org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload, state, published_at)
           VALUES
             ($2, 'distribution.publish.requested', 'distribution', $1,
              (SELECT concat('distribution:', id::text, ':distribution.publish.requested:at:', floor(extract(epoch from scheduled_at) * 1000)::bigint::text) FROM distributions WHERE id = $1),
              jsonb_build_object('distribution_id', $1, 'version', 1),
              'published', now())`,
          [futureProtectedId, organizationId],
        );
      });

      await Effect.runPromise(sweepDueDistributions(env));

      await runSystemTransaction(env, async (client) => {
        const withinHorizonEvents = await client.query<{
          dedupe_key: string;
          payload: { distribution_id: string; version: number };
          state: string;
          topic: string;
        }>(
          `SELECT dedupe_key, payload, state, topic
           FROM outbox_events
           WHERE aggregate_id = $1
           ORDER BY created_at`,
          [withinHorizonId],
        );
        expect(withinHorizonEvents.rows).toHaveLength(1);
        expect(withinHorizonEvents.rows[0]).toMatchObject({
          payload: { distribution_id: withinHorizonId, version: 1 },
          state: "pending",
          topic: "distribution.publish.requested",
        });
        expect(withinHorizonEvents.rows[0]?.dedupe_key).toMatch(
          new RegExp(
            `^distribution:${withinHorizonId}:distribution\\.publish\\.requested:at:\\d+$`,
          ),
        );

        const beyondHorizonEvents = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE aggregate_id = $1`,
          [beyondHorizonId],
        );
        expect(beyondHorizonEvents.rows[0]?.count).toBe("0");

        const overdueLostEvents = await client.query<{
          dedupe_key: string;
          payload: { distribution_id: string; version: number };
          state: string;
          topic: string;
        }>(
          `SELECT dedupe_key, payload, state, topic
           FROM outbox_events
           WHERE aggregate_id = $1
           ORDER BY created_at`,
          [overdueLostId],
        );
        expect(overdueLostEvents.rows).toHaveLength(2);
        expect(overdueLostEvents.rows[0]?.state).toBe("published");
        expect(overdueLostEvents.rows[1]).toMatchObject({
          payload: { distribution_id: overdueLostId, version: 1 },
          state: "pending",
          topic: "distribution.publish.requested",
        });
        expect(overdueLostEvents.rows[1]?.dedupe_key).toMatch(
          new RegExp(
            `^distribution:${overdueLostId}:distribution\\.publish\\.requested:at:\\d+:recovery:\\d+$`,
          ),
        );

        const activePendingEvents = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE aggregate_id = $1`,
          [activePendingId],
        );
        expect(activePendingEvents.rows[0]?.count).toBe("1");

        const activeLeasedEvents = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE aggregate_id = $1`,
          [activeLeasedId],
        );
        expect(activeLeasedEvents.rows[0]?.count).toBe("1");

        const futureProtectedEvents = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE aggregate_id = $1`,
          [futureProtectedId],
        );
        expect(futureProtectedEvents.rows[0]?.count).toBe("1");

        const distributionsState = await client.query<{
          id: string;
          status: string;
        }>(
          `SELECT id, status
           FROM distributions
           WHERE id = ANY($1::uuid[])
           ORDER BY id`,
          [testIds],
        );
        expect(distributionsState.rows).toEqual([
          { id: withinHorizonId, status: "scheduled" },
          { id: overdueLostId, status: "scheduled" },
          { id: activePendingId, status: "scheduled" },
          { id: activeLeasedId, status: "scheduled" },
          { id: futureProtectedId, status: "scheduled" },
          { id: beyondHorizonId, status: "scheduled" },
        ]);
      });

      await Effect.runPromise(sweepDueDistributions(env));

      await runSystemTransaction(env, async (client) => {
        const totalEvents = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM outbox_events
           WHERE aggregate_id = ANY($1::uuid[])`,
          [testIds],
        );
        expect(totalEvents.rows[0]?.count).toBe("6");
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id = ANY($1::uuid[])`, [
          testIds,
        ]);
        await client.query(`DELETE FROM distributions WHERE id = ANY($1::uuid[])`, [testIds]);
      });
    }
  });

  it("keeps due retry and reconciliation work retryable when outbox insertion dedupes", async () => {
    const retryId = "93000000-0000-4000-8000-000000000036";
    const reconciliationId = "93000000-0000-4000-8000-000000000037";
    await runSystemTransaction(env, async (client) => {
      for (const distributionId of [retryId, reconciliationId]) {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
      }
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, attempt_count, next_attempt_at, failure_code,
            failure_retryable, error_message, reconciliation_attempt_count)
         VALUES
           ($1, $3, $4,
            $5,
            '50000000-0000-4000-8000-000000000001',
            'youtube', 'failed', 2, now() - INTERVAL '1 minute',
            'rate_limited', true, 'retry me', 0),
           ($2, $3, $4,
            $6,
            '50000000-0000-4000-8000-000000000001',
            'youtube', 'awaiting_provider', 1, now() - INTERVAL '1 minute',
            NULL, NULL, NULL, 1)`,
        [
          retryId,
          reconciliationId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(retryId),
          postIdForDistribution(reconciliationId),
        ],
      );
      await client.query(
        `INSERT INTO outbox_events
           (org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload)
         VALUES
           ($1::uuid, 'distribution.publish.requested', 'distribution', $2::uuid, $3,
            jsonb_build_object('distribution_id', $2::text, 'version', 1)),
           ($1::uuid, 'distribution.reconcile.requested', 'distribution', $4::uuid, $5,
            jsonb_build_object('distribution_id', $4::text, 'version', 1))`,
        [
          organizationId,
          retryId,
          `distribution:${retryId}:automatic-retry:3`,
          reconciliationId,
          `distribution:${reconciliationId}:reconcile:2`,
        ],
      );
    });

    await expect(enqueueFixtureDistributions(2)).resolves.toBe(0);
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        failure_code: string | null;
        failure_retryable: boolean | null;
        id: string;
        next_attempt_at: Date | null;
        status: string;
      }>(
        `SELECT id, status, next_attempt_at, failure_code, failure_retryable
         FROM distributions
         WHERE id IN ($1, $2)
         ORDER BY id`,
        [retryId, reconciliationId],
      );
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toMatchObject({
        failure_code: "rate_limited",
        failure_retryable: true,
        id: retryId,
        status: "failed",
      });
      expect(result.rows[0]!.next_attempt_at).toBeInstanceOf(Date);
      expect(result.rows[1]).toMatchObject({
        failure_code: null,
        failure_retryable: null,
        id: reconciliationId,
        status: "awaiting_provider",
      });
      expect(result.rows[1]!.next_attempt_at).toBeInstanceOf(Date);
      await client.query("DELETE FROM distributions WHERE id IN ($1, $2)", [
        retryId,
        reconciliationId,
      ]);
      await client.query("DELETE FROM outbox_events WHERE aggregate_id IN ($1, $2)", [
        retryId,
        reconciliationId,
      ]);
    });
  });

  it("processes a delayed unavailable-provider delivery once across duplicate delivery", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000004";
    const eventId = "automation-integration-distribution";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, next_attempt_at)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'queued', now() - INTERVAL '1 day'
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const message = {
      ...outboxMessage(eventId, distributionId, "distribution.publish.requested"),
      attempt: 9,
      payload: { distribution_id: distributionId },
    } as const;

    await expect(
      Effect.runPromise(
        Effect.provide(processDistributionMessage(env, message), integrationJobLayer(env)),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(processDistributionMessage(env, message), integrationJobLayer(env)),
      ),
    ).resolves.toBe("skipped");
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        event_outcome: string;
        failure_code: string;
        failure_retryable: boolean;
        operation_count: string;
        status: string;
      }>(
        `SELECT distribution.status,
                distribution.failure_code,
                distribution.failure_retryable,
                event.outcome AS event_outcome,
                COUNT(operation.id)::text AS operation_count
         FROM distributions AS distribution
         JOIN async_job_events AS event ON event.event_key = $2
         LEFT JOIN provider_operations AS operation
           ON operation.distribution_id = distribution.id
          AND operation.idempotency_key = $3
         WHERE distribution.id = $1
         GROUP BY distribution.id, event.outcome`,
        [distributionId, `outbox:${eventId}`, `queue:${eventId}`],
      );
      expect(result.rows[0]).toEqual({
        event_outcome: "succeeded",
        failure_code: "provider_unavailable",
        failure_retryable: false,
        operation_count: "1",
        status: "failed",
      });
    });
  });

  it("schedules only bounded safe provider retries with provider backoff", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000008";
    try {
      await runSystemTransaction(env, async (client) => {
        await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
          automationDistributionFixtureIds,
        ]);
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
        await client.query(
          `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'queued'
         )`,
          [
            distributionId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(distributionId),
          ],
        );
      });
      const publish = vi.fn(async () => {
        throw new ProviderAdapterError(
          classifyProviderFailure({
            code: "rate_limited",
            retryAfterSeconds: 30,
            status: 429,
          }),
        );
      });
      const dependencies = {
        decryptToken: async (stored: string) => stored,
        mediaFor: async (request: { contentType: string; fileSize: number }) => ({
          contentType: request.contentType,
          fileSize: request.fileSize,
          mode: "remote_ingest" as const,
          url: "https://r2.example/signed-object",
        }),
        providerRegistry: youtubeRegistry(publish),
        random: () => 1,
      };
      const firstMessage = {
        ...outboxMessage(
          "automation-integration-provider-rate-limit-1",
          distributionId,
          "distribution.publish.requested",
        ),
        payload: { distribution_id: distributionId },
      } as const;

      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(env, firstMessage, dependencies),
            integrationJobLayer(env, dependencies.providerRegistry),
          ),
        ),
      ).resolves.toBe("processed");
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          attempt_count: number;
          failure_retryable: boolean;
          retry_in_seconds: number;
          status: string;
        }>(
          `SELECT status, attempt_count, failure_retryable,
                EXTRACT(EPOCH FROM (next_attempt_at - now()))::integer
                  AS retry_in_seconds
         FROM distributions WHERE id = $1`,
          [distributionId],
        );
        expect(result.rows[0]).toMatchObject({
          attempt_count: 1,
          failure_retryable: true,
          status: "failed",
        });
        expect(result.rows[0]!.retry_in_seconds).toBeGreaterThanOrEqual(28);
        expect(result.rows[0]!.retry_in_seconds).toBeLessThanOrEqual(30);
      });
      await expect(enqueueFixtureDistributions()).resolves.toBe(0);

      await runSystemTransaction(env, (client) =>
        client.query(
          `UPDATE distributions
         SET next_attempt_at = now() - INTERVAL '1 second'
         WHERE id = $1`,
          [distributionId],
        ),
      );
      await expect(enqueueFixtureDistributions()).resolves.toBe(1);
      await expect(enqueueFixtureDistributions()).resolves.toBe(0);
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          dedupe_key: string;
          failure_code: string | null;
          next_attempt_at: Date | null;
          status: string;
        }>(
          `SELECT distribution.status, distribution.failure_code,
                distribution.next_attempt_at, event.dedupe_key
         FROM distributions AS distribution
         JOIN outbox_events AS event
           ON event.aggregate_id = distribution.id
          AND event.topic = 'distribution.publish.requested'
         WHERE distribution.id = $1`,
          [distributionId],
        );
        expect(result.rows).toEqual([
          {
            dedupe_key: `distribution:${distributionId}:automatic-retry:2`,
            failure_code: null,
            next_attempt_at: null,
            status: "queued",
          },
        ]);
        await client.query("UPDATE distributions SET attempt_count = 4 WHERE id = $1", [
          distributionId,
        ]);
        await client.query(
          "DELETE FROM rate_limit_budgets WHERE platform = 'youtube' AND account_id = 'local-youtube-alpha'",
        );
      });

      const finalMessage = {
        ...firstMessage,
        event_id: "automation-integration-provider-rate-limit-5",
      };
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(env, finalMessage, dependencies),
            integrationJobLayer(env, dependencies.providerRegistry),
          ),
        ),
      ).resolves.toBe("processed");
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          attempt_count: number;
          failure_retryable: boolean;
          next_attempt_at: Date | null;
          status: string;
        }>(
          `SELECT status, attempt_count, failure_retryable, next_attempt_at
         FROM distributions WHERE id = $1`,
          [distributionId],
        );
        expect(result.rows[0]).toEqual({
          attempt_count: 5,
          failure_retryable: true,
          next_attempt_at: null,
          status: "failed",
        });
      });
      expect(publish).toHaveBeenCalledTimes(2);
    } finally {
      await runSystemTransaction(env, (client) => client.query("DELETE FROM rate_limit_budgets"));
    }
  });

  it("publishes through an accepted adapter and commits provider evidence atomically", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000005";
    const eventId = "automation-integration-provider-success";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: {
          descriptionOverride: "Release description",
          hashtags: ["launch"],
          platformAccountId: seededYouTubeAccountId,
          titleOverride: "Release title",
        },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, title_override, description_override, hashtags)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'queued', 'Release title', 'Release description',
           ARRAY['launch']::text[]
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "operation-1",
      providerPostId: "post-1",
      providerUrl: "https://provider.example/posts/1?access_token=must-not-persist",
    }));
    const registry = youtubeRegistry(publish);
    const message = {
      ...outboxMessage(eventId, distributionId, "distribution.publish.requested"),
      payload: { distribution_id: distributionId },
    } as const;

    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, message, {
            decryptToken: async (stored) => `decrypted:${stored}`,
            mediaFor: async (request) => ({
              contentType: request.contentType,
              fileSize: request.fileSize,
              mode: "remote_ingest",
              url: "https://r2.example/signed-object?signature=private",
            }),
            providerRegistry: registry,
          }),
          integrationJobLayer(env, registry),
        ),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, message, {
            decryptToken: async (stored) => `decrypted:${stored}`,
            providerRegistry: registry,
          }),
          integrationJobLayer(env, registry),
        ),
      ),
    ).resolves.toBe("skipped");

    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: `queue:${eventId}` }),
      {
        accessToken: "decrypted:local-only-not-a-provider-credential",
        accountId: "local-youtube-alpha",
      },
      expect.objectContaining({
        caption: "Release title\n\nRelease description\n\n#launch",
        idempotencyKey: `queue:${eventId}`,
        media: [expect.objectContaining({ mode: "remote_ingest" })],
      }),
    );
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        analytics_next_sync_at: Date;
        comments_next_sync_at: Date;
        event_outcome: string;
        operation_status: string;
        platform_post_id: string;
        platform_url: string;
        provider_operation_id: string;
        status: string;
      }>(
        `SELECT distribution.status, distribution.platform_post_id,
                distribution.platform_url, distribution.provider_operation_id,
                distribution.analytics_next_sync_at,
                distribution.comments_next_sync_at,
                operation.status AS operation_status,
                event.outcome AS event_outcome
         FROM distributions AS distribution
         JOIN provider_operations AS operation
           ON operation.distribution_id = distribution.id
         JOIN async_job_events AS event
           ON event.event_key = $2
         WHERE distribution.id = $1`,
        [distributionId, `outbox:${eventId}`],
      );
      expect(result.rows[0]).toMatchObject({
        event_outcome: "succeeded",
        operation_status: "succeeded",
        platform_post_id: "post-1",
        platform_url: "https://provider.example/posts/1",
        provider_operation_id: "operation-1",
        status: "published",
      });
      expect(result.rows[0]!.analytics_next_sync_at).toBeInstanceOf(Date);
      expect(result.rows[0]!.comments_next_sync_at).toBeInstanceOf(Date);
    });
  });

  it("retries an active provider intent then reconciles it after lease expiry without reposting", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000006";
    const eventId = "automation-integration-provider-crash";
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerPostId: "must-not-be-called",
    }));
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'processing'
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
      await client.query(
        `INSERT INTO async_job_events
           (event_key, job_type, aggregate_id, outcome, lease_expires_at,
            org_id, aggregate_type)
         VALUES ($1, 'distribution.publish.requested', $2, 'processing',
                 now() + INTERVAL '5 minutes', $3, 'distribution')`,
        [`outbox:${eventId}`, distributionId, organizationId],
      );
      await client.query(
        `INSERT INTO provider_operations
           (org_id, distribution_id, operation, idempotency_key, status)
         VALUES ($1, $2, 'publish', $3, 'started')`,
        [organizationId, distributionId, `queue:${eventId}`],
      );
    });
    const message = {
      ...outboxMessage(eventId, distributionId, "distribution.publish.requested"),
      payload: { distribution_id: distributionId },
    } as const;

    const flipRegistry = youtubeRegistry(publish);
    const deferred = await Effect.runPromise(
      Effect.provide(
        Effect.flip(
          processDistributionMessage(env, message, {
            decryptToken: async (stored) => stored,
            providerRegistry: flipRegistry,
          }),
        ),
        integrationJobLayer(env, flipRegistry),
      ),
    );
    expect(deferred).toBeInstanceOf(RetryableJobError);
    await runSystemTransaction(env, (client) =>
      client.query(
        `UPDATE async_job_events
         SET lease_expires_at = now() - INTERVAL '1 second'
         WHERE event_key = $1`,
        [`outbox:${eventId}`],
      ),
    );
    const syncRegistry = youtubeRegistry(publish);
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, message, {
            decryptToken: async (stored) => stored,
            providerRegistry: syncRegistry,
          }),
          integrationJobLayer(env, syncRegistry),
        ),
      ),
    ).resolves.toBe("skipped");
    expect(publish).not.toHaveBeenCalled();

    await runSystemTransaction(env, (client) =>
      client.query(
        `UPDATE distributions
         SET updated_at = now() - INTERVAL '6 minutes'
         WHERE id = $1`,
        [distributionId],
      ),
    );
    await expect(enqueueFixtureDistributions()).resolves.toBe(1);

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        event_outcome: string;
        failure_code: string;
        operation_status: string;
        status: string;
      }>(
        `SELECT distribution.status, distribution.failure_code,
                operation.status AS operation_status,
                event.outcome AS event_outcome
         FROM distributions AS distribution
         JOIN provider_operations AS operation
           ON operation.distribution_id = distribution.id
         JOIN async_job_events AS event
           ON event.event_key = $2
         WHERE distribution.id = $1`,
        [distributionId, `outbox:${eventId}`],
      );
      expect(result.rows[0]).toEqual({
        event_outcome: "skipped",
        failure_code: "provider_outcome_ambiguous",
        operation_status: "started",
        status: "needs_reconciliation",
      });
      const events = await client.query<{
        dedupe_key: string;
        topic: string;
      }>(
        `SELECT dedupe_key, topic FROM outbox_events
         WHERE aggregate_id = $1`,
        [distributionId],
      );
      expect(events.rows).toEqual([
        {
          dedupe_key: `distribution:${distributionId}:reconcile:1`,
          topic: "distribution.reconcile.requested",
        },
      ]);
    });
  });

  it("keeps an in-flight cancellation non-terminal without a provider cancel adapter", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000007";
    const eventId = "automation-integration-provider-cancel";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, cancel_requested_at)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'cancel_requested', now()
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const message = {
      ...outboxMessage(eventId, distributionId, "distribution.cancel.requested"),
      payload: { distribution_id: distributionId },
    } as const;

    await expect(
      Effect.runPromise(
        Effect.provide(processDistributionMessage(env, message), integrationJobLayer(env)),
      ),
    ).resolves.toBe("processed");
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        event_outcome: string;
        failure_code: string;
        operation_status: string;
        status: string;
      }>(
        `SELECT distribution.status, distribution.failure_code,
                operation.status AS operation_status,
                event.outcome AS event_outcome
         FROM distributions AS distribution
         JOIN provider_operations AS operation
           ON operation.distribution_id = distribution.id
         JOIN async_job_events AS event
           ON event.event_key = $2
         WHERE distribution.id = $1`,
        [distributionId, `outbox:${eventId}`],
      );
      expect(result.rows[0]).toEqual({
        event_outcome: "succeeded",
        failure_code: "provider_cancel_unavailable",
        operation_status: "needs_reconciliation",
        status: "needs_reconciliation",
      });
    });
  });

  it("commits a confirmed provider cancellation through the accepted adapter", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000009";
    const eventId = "automation-integration-provider-cancel-success";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, provider_operation_id, platform_post_id,
            cancel_requested_at)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'cancel_requested', 'publish-operation-1', 'post-1', now()
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerPostId: "must-not-publish",
    }));
    const cancelPublication = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "cancel-operation-1",
    }));
    const message = {
      ...outboxMessage(eventId, distributionId, "distribution.cancel.requested"),
      payload: { distribution_id: distributionId },
    } as const;

    const syncRegistry = youtubeRegistry(publish, cancelPublication);
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, message, {
            decryptToken: async (stored) => `decrypted:${stored}`,
            providerRegistry: syncRegistry,
          }),
          integrationJobLayer(env, syncRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    expect(publish).not.toHaveBeenCalled();
    expect(cancelPublication).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: `queue:${eventId}` }),
      {
        accessToken: "decrypted:local-only-not-a-provider-credential",
        accountId: "local-youtube-alpha",
      },
      {
        providerOperationId: "publish-operation-1",
        providerPostId: "post-1",
      },
    );
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        event_outcome: string;
        failure_code: string | null;
        operation_status: string;
        provider_operation_id: string;
        status: string;
      }>(
        `SELECT distribution.status, distribution.failure_code,
                operation.status AS operation_status,
                operation.provider_operation_id,
                event.outcome AS event_outcome
         FROM distributions AS distribution
         JOIN provider_operations AS operation
           ON operation.distribution_id = distribution.id
          AND operation.operation = 'cancel'
         JOIN async_job_events AS event
           ON event.event_key = $2
         WHERE distribution.id = $1`,
        [distributionId, `outbox:${eventId}`],
      );
      expect(result.rows[0]).toEqual({
        event_outcome: "succeeded",
        failure_code: null,
        operation_status: "succeeded",
        provider_operation_id: "cancel-operation-1",
        status: "cancelled",
      });
    });
  });

  it("preserves confirmed publish evidence when cancellation completes during an in-flight publish", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000038";
    const publishEventId = "automation-integration-provider-cancel-race-publish";
    const cancelEventId = "automation-integration-provider-cancel-race-cancel";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'queued'
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });

    let releasePublish!: (result: {
      outcome: "confirmed_success";
      providerOperationId: string;
      providerPostId: string;
      providerUrl: string;
    }) => void;
    let markPublishStarted!: () => void;
    const publishStarted = new Promise<void>((resolve) => {
      markPublishStarted = resolve;
    });
    const publish = vi.fn(
      () =>
        new Promise<{
          outcome: "confirmed_success";
          providerOperationId: string;
          providerPostId: string;
          providerUrl: string;
        }>((resolve) => {
          releasePublish = resolve;
          markPublishStarted();
        }),
    );
    const cancelPublication = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "cancel-operation-race",
    }));
    const registry = youtubeRegistry(publish, cancelPublication);
    const dependencies = {
      decryptToken: async (stored: string) => `decrypted:${stored}`,
      mediaFor: async (request: { contentType: string; fileSize: number }) => ({
        contentType: request.contentType,
        fileSize: request.fileSize,
        mode: "remote_ingest" as const,
        url: "https://r2.example/signed-object",
      }),
      providerRegistry: registry,
    };
    const publishMessage = {
      ...outboxMessage(publishEventId, distributionId, "distribution.publish.requested"),
      payload: { distribution_id: distributionId },
    } as const;

    const publishPromise = Effect.runPromise(
      Effect.provide(
        processDistributionMessage(env, publishMessage, dependencies),
        integrationJobLayer(env, dependencies.providerRegistry),
      ),
    );
    await publishStarted;
    expect(publish).toHaveBeenCalledOnce();

    await runSystemTransaction(env, (client) =>
      client.query(
        `UPDATE distributions
         SET status = 'cancel_requested', cancel_requested_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [distributionId],
      ),
    );
    const cancelMessage = {
      ...outboxMessage(cancelEventId, distributionId, "distribution.cancel.requested"),
      payload: { distribution_id: distributionId },
    } as const;
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, cancelMessage, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    expect(cancelPublication).not.toHaveBeenCalled();

    releasePublish({
      outcome: "confirmed_success",
      providerOperationId: "publish-operation-race",
      providerPostId: "post-race",
      providerUrl: "https://provider.example/posts/race?access_token=private",
    });
    await expect(publishPromise).resolves.toBe("processed");

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        platform_post_id: string | null;
        platform_url: string | null;
        published_at: Date | null;
        publish_operation_status: string;
        status: string;
      }>(
        `SELECT distribution.status, distribution.platform_post_id,
                distribution.platform_url, distribution.published_at,
                publish.status AS publish_operation_status
         FROM distributions AS distribution
         JOIN provider_operations AS publish
           ON publish.distribution_id = distribution.id
          AND publish.operation = 'publish'
         WHERE distribution.id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toMatchObject({
        platform_post_id: "post-race",
        platform_url: "https://provider.example/posts/race",
        publish_operation_status: "succeeded",
        status: "published",
      });
      expect(result.rows[0]!.published_at).toBeInstanceOf(Date);
    });
  });

  it("polls provider publication status to a confirmed durable result", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000010";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status)
         VALUES (
           $1, $2, $3,
           $4,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'queued'
         )`,
        [
          distributionId,
          organizationId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "publish-operation-10",
    }));
    const lookupPublication = vi
      .fn()
      .mockResolvedValueOnce({
        providerOperationId: "publish-operation-10",
        state: "processing" as const,
      })
      .mockResolvedValueOnce({
        result: {
          outcome: "confirmed_success" as const,
          providerOperationId: "publish-operation-10",
          providerPostId: "post-10",
          providerUrl: "https://provider.example/posts/10?access_token=must-not-persist",
        },
        state: "published" as const,
      });
    const registry = youtubeRegistry(publish, undefined, lookupPublication);

    const dependencies = {
      decryptToken: async (stored: string) => `decrypted:${stored}`,
      mediaFor: async (request: { contentType: string; fileSize: number }) => ({
        contentType: request.contentType,
        fileSize: request.fileSize,
        mode: "remote_ingest" as const,
        url: "https://r2.example/signed-object",
      }),
      providerRegistry: registry,
      random: () => 1,
    };
    const publishMessage = {
      ...outboxMessage(
        "automation-integration-provider-pending",
        distributionId,
        "distribution.publish.requested",
      ),
      payload: { distribution_id: distributionId },
    } as const;
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, publishMessage, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        poll_delay_seconds: number | null;
        provider_operation_id: string;
        provider_poll_attempts: number;
        reconciliation_attempt_count: number;
        status: string;
      }>(
        `SELECT status, provider_operation_id,
                reconciliation_attempt_count, provider_poll_attempts,
                extract(epoch FROM (next_attempt_at - updated_at))::int
                  AS poll_delay_seconds
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toMatchObject({
        poll_delay_seconds: providerPollIntervalSeconds,
        provider_operation_id: "publish-operation-10",
        provider_poll_attempts: 0,
        reconciliation_attempt_count: 0,
        status: "awaiting_provider",
      });
      await client.query(
        `UPDATE distributions
         SET next_attempt_at = now() - INTERVAL '1 second'
         WHERE id = $1`,
        [distributionId],
      );
    });

    await expect(enqueueFixtureDistributions()).resolves.toBe(0);
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        dedupe_key: string;
        next_attempt_at: Date | null;
        status: string;
        topic: string;
      }>(
        `SELECT distribution.status, distribution.next_attempt_at,
                event.topic, event.dedupe_key
         FROM distributions AS distribution
         JOIN outbox_events AS event ON event.aggregate_id = distribution.id
         WHERE distribution.id = $1`,
        [distributionId],
      );
      expect(result.rows).toEqual([
        {
          dedupe_key: `distribution:${distributionId}:reconcile:1`,
          next_attempt_at: expect.any(Date),
          status: "awaiting_provider",
          topic: "distribution.reconcile.requested",
        },
      ]);
    });
    const firstMessage = {
      ...outboxMessage(
        "automation-integration-provider-reconcile-1",
        distributionId,
        "distribution.reconcile.requested",
      ),
      payload: { distribution_id: distributionId },
    } as const;
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, firstMessage, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        poll_delay_seconds: number | null;
        provider_poll_attempts: number;
        reconciliation_attempt_count: number;
        status: string;
      }>(
        `SELECT status, reconciliation_attempt_count, provider_poll_attempts,
                extract(epoch FROM (next_attempt_at - updated_at))::int
                  AS poll_delay_seconds
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toMatchObject({
        poll_delay_seconds: providerPollIntervalSeconds,
        provider_poll_attempts: 1,
        reconciliation_attempt_count: 1,
        status: "awaiting_provider",
      });
      await client.query(
        `UPDATE distributions
         SET next_attempt_at = now() - INTERVAL '1 second'
         WHERE id = $1`,
        [distributionId],
      );
    });

    await expect(enqueueFixtureDistributions()).resolves.toBe(0);
    const secondMessage = {
      ...firstMessage,
      event_id: "automation-integration-provider-reconcile-2",
    };
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(env, secondMessage, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    expect(publish).toHaveBeenCalledOnce();
    expect(lookupPublication).toHaveBeenCalledTimes(2);
    expect(lookupPublication).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: expect.any(String) }),
      {
        accessToken: "decrypted:local-only-not-a-provider-credential",
        accountId: "local-youtube-alpha",
      },
      { providerOperationId: "publish-operation-10" },
    );
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        next_attempt_at: Date | null;
        platform_post_id: string;
        platform_url: string;
        provider_poll_attempts: number;
        reconciliation_attempt_count: number;
        status: string;
      }>(
        `SELECT status, reconciliation_attempt_count, next_attempt_at,
                provider_poll_attempts, platform_post_id, platform_url
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toEqual({
        next_attempt_at: null,
        platform_post_id: "post-10",
        platform_url: "https://provider.example/posts/10",
        provider_poll_attempts: 1,
        reconciliation_attempt_count: 2,
        status: "published",
      });
    });
  });

  it("fails an unfinished provider publication once its poll budget is spent", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000011";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: seededYouTubeAccountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, provider_operation_id,
            reconciliation_attempt_count, provider_poll_attempts,
            next_attempt_at)
         VALUES (
           $1, $2, $5,
           $6,
           '50000000-0000-4000-8000-000000000001',
           'youtube', 'awaiting_provider', 'publish-operation-11', $3, $4,
           now() - INTERVAL '1 second'
         )`,
        [
          distributionId,
          organizationId,
          maximumProviderPollAttempts - 1,
          maximumProviderPollAttempts - 1,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
    });
    const lookupPublication = vi.fn(async () => ({
      providerOperationId: "publish-operation-11",
      state: "processing" as const,
    }));
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "publish-operation-11",
    }));

    const syncRegistry = youtubeRegistry(publish, undefined, lookupPublication);
    await expect(
      Effect.runPromise(
        Effect.provide(
          processDistributionMessage(
            env,
            {
              ...outboxMessage(
                "automation-integration-provider-poll-budget",
                distributionId,
                "distribution.reconcile.requested",
              ),
              payload: { distribution_id: distributionId },
            },
            {
              decryptToken: async (stored: string) => `decrypted:${stored}`,
              providerRegistry: syncRegistry,
              random: () => 1,
            },
          ),
          integrationJobLayer(env, syncRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    expect(lookupPublication).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();

    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        failure_code: string | null;
        failure_retryable: boolean | null;
        next_attempt_at: Date | null;
        provider_poll_attempts: number;
        status: string;
      }>(
        `SELECT status, failure_code, failure_retryable, next_attempt_at,
                provider_poll_attempts
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toEqual({
        failure_code: "provider_poll_budget_exhausted",
        failure_retryable: false,
        next_attempt_at: null,
        provider_poll_attempts: maximumProviderPollAttempts,
        status: "failed",
      });
    });
  });
  it("arms an immediate reconcile trigger for an ambiguous publish outcome without provider evidence", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000055";
    const publishEventId = "automation-integration-ambiguous-publish";
    const reconcileEventId = "automation-integration-ambiguous-reconcile";
    try {
      await runSystemTransaction(env, async (client) => {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status)
           VALUES (
             $1, $2, $3,
             $4,
             '50000000-0000-4000-8000-000000000001',
             'youtube', 'queued'
           )`,
          [
            distributionId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(distributionId),
          ],
        );
      });

      const publish = vi.fn(async () => ({
        failure: {
          classification: "ambiguous" as const,
          code: "provider_timeout",
          message: "The provider outcome could not be confirmed.",
          retryable: false,
        },
        outcome: "unknown" as const,
      }));
      const syncRegistry = youtubeRegistry(publish);
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(
              env,
              {
                ...outboxMessage(publishEventId, distributionId, "distribution.publish.requested"),
                payload: { distribution_id: distributionId },
              },
              {
                decryptToken: async (stored) => `decrypted:${stored}`,
                mediaFor: async (request: { contentType: string; fileSize: number }) => ({
                  contentType: request.contentType,
                  fileSize: request.fileSize,
                  mode: "remote_ingest" as const,
                  url: "https://r2.example/signed-object",
                }),
                providerRegistry: syncRegistry,
                random: () => 1,
              },
            ),
            integrationJobLayer(env, syncRegistry),
          ),
        ),
      ).resolves.toBe("processed");

      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          dedupe_key: string;
          failure_code: string | null;
          next_attempt_at: Date | null;
          status: string;
          topic: string;
        }>(
          `SELECT distribution.status, distribution.failure_code,
                  distribution.next_attempt_at, event.topic, event.dedupe_key
           FROM distributions AS distribution
           JOIN outbox_events AS event ON event.aggregate_id = distribution.id
           WHERE distribution.id = $1`,
          [distributionId],
        );
        expect(result.rows).toEqual([
          {
            dedupe_key: `distribution:${distributionId}:reconcile:1`,
            failure_code: "provider_timeout",
            next_attempt_at: expect.any(Date),
            status: "needs_reconciliation",
            topic: "distribution.reconcile.requested",
          },
        ]);
      });

      const lookupPublication = vi.fn(async () => ({
        state: "not_found" as const,
      }));
      const syncRegistry2 = youtubeRegistry(publish, undefined, lookupPublication);
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(
              env,
              {
                ...outboxMessage(
                  reconcileEventId,
                  distributionId,
                  "distribution.reconcile.requested",
                ),
                payload: { distribution_id: distributionId },
              },
              {
                decryptToken: async (stored) => `decrypted:${stored}`,
                providerRegistry: syncRegistry2,
                random: () => 1,
              },
            ),
            integrationJobLayer(env, syncRegistry2),
          ),
        ),
      ).resolves.toBe("processed");

      expect(publish).toHaveBeenCalledTimes(1);
      expect(lookupPublication).not.toHaveBeenCalled();
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          failure_code: string | null;
          failure_retryable: boolean | null;
          next_attempt_at: Date | null;
          status: string;
        }>(
          `SELECT status, failure_code, failure_retryable, next_attempt_at
           FROM distributions WHERE id = $1`,
          [distributionId],
        );
        expect(result.rows[0]).toEqual({
          failure_code: "provider_lookup_evidence_unavailable",
          failure_retryable: false,
          next_attempt_at: null,
          status: "failed",
        });
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id = $1`, [distributionId]);
        await client.query(`DELETE FROM provider_operations WHERE distribution_id = $1`, [
          distributionId,
        ]);
        await client.query(`DELETE FROM async_job_events WHERE event_key IN ($1, $2)`, [
          `outbox:${publishEventId}`,
          `outbox:${reconcileEventId}`,
        ]);
        await client.query(`DELETE FROM distributions WHERE id = $1`, [distributionId]);
      });
    }
  });

  it("fails a distribution terminally once the reconciliation budget is exhausted", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000056";
    const reconcileEventId = "automation-integration-reconcile-exhausted";
    try {
      await runSystemTransaction(env, async (client) => {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: seededYouTubeAccountId },
        });
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id,
              platform, status, provider_operation_id,
              reconciliation_attempt_count, next_attempt_at)
           VALUES (
             $1, $2, $3,
             $4,
             '50000000-0000-4000-8000-000000000001',
             'youtube', 'needs_reconciliation', 'publish-operation-56', $5,
             now() - INTERVAL '1 second'
           )`,
          [
            distributionId,
            organizationId,
            seededAlphaProfileId,
            postIdForDistribution(distributionId),
            maximumReconciliationAttempts - 1,
          ],
        );
      });

      const lookupPublication = vi.fn(async () => ({
        result: {
          failure: {
            classification: "ambiguous" as const,
            code: "provider_outcome_unknown",
            message: "The provider outcome could not be confirmed.",
            retryable: false,
          },
          outcome: "unknown" as const,
          providerOperationId: "publish-operation-56",
        },
        state: "unknown" as const,
      }));
      const publish = vi.fn(async () => ({
        outcome: "confirmed_success" as const,
        providerPostId: "must-not-run",
      }));

      const syncRegistry = youtubeRegistry(publish, undefined, lookupPublication, {
        baseDelaySeconds: 15,
        maxAttempts: maximumReconciliationAttempts,
        maxDelaySeconds: 300,
      });
      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(
              env,
              {
                ...outboxMessage(
                  reconcileEventId,
                  distributionId,
                  "distribution.reconcile.requested",
                ),
                payload: { distribution_id: distributionId },
              },
              {
                decryptToken: async (stored) => `decrypted:${stored}`,
                providerRegistry: syncRegistry,
                random: () => 1,
              },
            ),
            integrationJobLayer(env, syncRegistry),
          ),
        ),
      ).resolves.toBe("processed");

      expect(lookupPublication).toHaveBeenCalledOnce();
      expect(publish).not.toHaveBeenCalled();
      await runSystemTransaction(env, async (client) => {
        const result = await client.query<{
          failure_code: string | null;
          failure_retryable: boolean | null;
          next_attempt_at: Date | null;
          status: string;
        }>(
          `SELECT status, failure_code, failure_retryable, next_attempt_at
           FROM distributions WHERE id = $1`,
          [distributionId],
        );
        expect(result.rows[0]).toEqual({
          failure_code: "provider_outcome_unknown",
          failure_retryable: false,
          next_attempt_at: null,
          status: "failed",
        });
        const events = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events
           WHERE aggregate_id = $1 AND topic = 'distribution.reconcile.requested'`,
          [distributionId],
        );
        expect(events.rows[0]?.count).toBe("0");
      });
    } finally {
      await runSystemTransaction(env, async (client) => {
        await client.query(`DELETE FROM outbox_events WHERE aggregate_id = $1`, [distributionId]);
        await client.query(`DELETE FROM provider_operations WHERE distribution_id = $1`, [
          distributionId,
        ]);
        await client.query(`DELETE FROM async_job_events WHERE event_key = $1`, [
          `outbox:${reconcileEventId}`,
        ]);
        await client.query(`DELETE FROM distributions WHERE id = $1`, [distributionId]);
      });
    }
  });

  it("leases due provider sync work and persists checkpoints atomically", async () => {
    const distributionId = "60000000-0000-4000-8000-000000000001";
    const accountId = "50000000-0000-4000-8000-000000000001";
    const now = new Date("2026-07-19T12:00:00Z");
    const analyticsMessages: unknown[] = [];
    const commentsMessages: unknown[] = [];
    const tokenMessages: unknown[] = [];
    const queue = (messages: unknown[]) =>
      fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          for (const entry of batch) messages.push(entry.body);
        }),
      });
    const syncEnv = {
      ...env,
      ANALYTICS_QUEUE: queue(analyticsMessages),
      COMMENTS_QUEUE: queue(commentsMessages),
      TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
      TOKEN_REFRESH_QUEUE: queue(tokenMessages),
    } satisfies AutomationEnv;
    const syncCipher = tokenCipherFor(syncEnv);
    const storedAccessToken = await syncCipher.encrypt("sync-access-old");
    const storedRefreshToken = await syncCipher.encrypt("sync-refresh-old");
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `DELETE FROM comments
         WHERE distribution_id = $1
           AND platform_comment_id LIKE 'automation-sync-%'`,
        [distributionId],
      );
      await client.query(
        `DELETE FROM analytics_snapshots
         WHERE distribution_id = $1 AND snapshot_at = $2`,
        [distributionId, now],
      );
      await client.query(
        `UPDATE distributions
         SET analytics_next_sync_at = NULL,
             comments_next_sync_at = NULL
         WHERE id <> $1`,
        [distributionId],
      );
      await client.query(
        `UPDATE distributions
         SET status = 'published', platform_post_id = 'local-post-alpha',
             analytics_cursor = NULL,
             analytics_next_sync_at = now() - INTERVAL '1 second',
             analytics_lease_expires_at = NULL,
             analytics_sync_event_id = NULL, analytics_attempt_count = 0,
             comments_cursor = NULL,
             comments_next_sync_at = now() - INTERVAL '1 second',
             comments_lease_expires_at = NULL,
             comments_sync_event_id = NULL, comments_attempt_count = 0,
             updated_at = now()
         WHERE id = $1`,
        [distributionId],
      );
      await client.query(
        `UPDATE platform_accounts
         SET access_token = $2,
             refresh_token = $3,
             token_expires_at = now() + INTERVAL '1 day',
             scopes = ARRAY['old-scope'], connection_status = 'connected',
             token_refresh_next_attempt_at = now() - INTERVAL '1 second',
             token_refresh_lease_expires_at = NULL,
             token_refresh_event_id = NULL,
             token_refresh_attempt_count = 0,
             token_refresh_last_error = NULL, reconnect_notified_at = NULL,
             updated_at = now()
         WHERE id = $1`,
        [accountId, storedAccessToken, storedRefreshToken],
      );
    });

    const listAnalytics = vi.fn(async () => ({
      items: [
        {
          comments: 12,
          impressions: 0,
          likes: 90,
          providerPostId: "local-post-alpha",
          reach: 0,
          recordedAt: "2026-07-19T11:59:00Z",
          shares: 15,
          views: 1_500,
          watchTimeSeconds: 0,
        },
      ],
    }));
    const listComments = vi
      .fn()
      .mockResolvedValueOnce({
        items: [
          {
            authorDisplayName: "First Viewer",
            body: "First synchronized comment",
            commentedAt: "2026-07-19T11:50:00Z",
            providerCommentId: "automation-sync-comment-1",
            providerPostId: "local-post-alpha",
          },
        ],
        nextCursor: "comments-page-2",
      })
      .mockResolvedValueOnce({
        items: [
          {
            authorDisplayName: "Second Viewer",
            body: "Second synchronized comment",
            commentedAt: "2026-07-19T11:55:00Z",
            providerCommentId: "automation-sync-comment-2",
            providerPostId: "local-post-alpha",
          },
        ],
      });
    const refreshAccessToken = vi.fn(async () => ({
      accessToken: "sync-access-new",
      expiresAt: new Date(Date.now() + 60 * 86_400_000).toISOString(),
      refreshToken: "sync-refresh-new",
      scopes: ["new-scope"],
    }));
    const registry = youtubeSyncRegistry(listAnalytics, listComments, refreshAccessToken);
    const decryptToken = (value: string) => tokenCipherFor(syncEnv).decrypt(value);

    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(syncEnv, { providerRegistry: registry }),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toEqual({ analytics: 1, comments: 1, token_refresh: 1 });
    const analyticsMessage = analyticsMessages[0] as Parameters<
      typeof processProviderSyncMessage
    >[1];
    const commentsMessage = commentsMessages[0] as Parameters<typeof processProviderSyncMessage>[1];
    const tokenMessage = tokenMessages[0] as Parameters<typeof processProviderSyncMessage>[1];
    const dependencies = {
      decryptToken,
      now: () => now,
      providerRegistry: registry,
      random: () => 1,
    };

    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(syncEnv, analyticsMessage, dependencies),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(syncEnv, commentsMessage, dependencies),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(syncEnv, tokenMessage, dependencies),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(syncEnv, analyticsMessage, dependencies),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toBe("skipped");

    const nextCommentsMessage = commentsMessages[1] as Parameters<
      typeof processProviderSyncMessage
    >[1];
    expect(nextCommentsMessage).toMatchObject({
      target_id: distributionId,
      workload: "comments",
    });
    expect(nextCommentsMessage.event_id).not.toBe(commentsMessage.event_id);
    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(syncEnv, { providerRegistry: registry }),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toEqual({ analytics: 0, comments: 0, token_refresh: 0 });
    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(syncEnv, nextCommentsMessage, dependencies),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toBe("processed");

    expect(listAnalytics).toHaveBeenCalledOnce();
    expect(listComments).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      {
        accessToken: "sync-access-new",
        accountId: "local-youtube-alpha",
      },
      { providerPostId: "local-post-alpha" },
      { cursor: "comments-page-2", limit: 100 },
    );
    expect(refreshAccessToken).toHaveBeenCalledWith(expect.any(Object), "sync-refresh-old");
    await runSystemTransaction(env, async (client) => {
      const analytics = await client.query<{
        count: number;
        likes: number | string;
        views: number | string;
      }>(
        `SELECT COUNT(*)::int AS count, MAX(views) AS views, MAX(likes) AS likes
         FROM analytics_snapshots
         WHERE distribution_id = $1 AND snapshot_at = $2`,
        [distributionId, now],
      );
      expect(analytics.rows[0]).toEqual({
        count: 1,
        likes: "90",
        views: "1500",
      });
      const comments = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM comments
         WHERE distribution_id = $1
           AND platform_comment_id LIKE 'automation-sync-%'`,
        [distributionId],
      );
      expect(comments.rows[0]?.count).toBe(2);
      const distribution = await client.query<{
        analytics_attempt_count: number;
        analytics_next_sync_at: Date;
        comments_attempt_count: number;
        comments_cursor: string | null;
        comments_next_sync_at: Date;
      }>(
        `SELECT analytics_attempt_count, analytics_next_sync_at,
                comments_attempt_count, comments_cursor,
                comments_next_sync_at
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(distribution.rows[0]).toMatchObject({
        analytics_attempt_count: 0,
        comments_attempt_count: 0,
        comments_cursor: null,
      });
      expect(distribution.rows[0]!.analytics_next_sync_at).toBeInstanceOf(Date);
      expect(distribution.rows[0]!.comments_next_sync_at).toBeInstanceOf(Date);
      const account = await client.query<{
        access_token: string;
        connection_status: string;
        refresh_token: string;
        scopes: string[];
        token_refresh_attempt_count: number;
        token_refresh_next_attempt_at: Date;
      }>(
        `SELECT access_token, refresh_token, scopes, connection_status,
                token_refresh_attempt_count, token_refresh_next_attempt_at
         FROM platform_accounts WHERE id = $1`,
        [accountId],
      );
      expect(account.rows[0]).toMatchObject({
        connection_status: "connected",
        scopes: ["new-scope"],
        token_refresh_attempt_count: 0,
      });
      await expect(tokenCipherFor(syncEnv).decrypt(account.rows[0]!.access_token)).resolves.toBe(
        "sync-access-new",
      );
      await expect(tokenCipherFor(syncEnv).decrypt(account.rows[0]!.refresh_token)).resolves.toBe(
        "sync-refresh-new",
      );
      expect(account.rows[0]!.token_refresh_next_attempt_at).toBeInstanceOf(Date);
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'local-only-not-a-provider-credential',
             refresh_token = NULL, token_expires_at = NULL,
             scopes = ARRAY['upload'], connection_status = 'connected',
             token_refresh_next_attempt_at = NULL, updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });
  });

  it("releases a provider-sync lease when Queue publication fails", async () => {
    const distributionId = "60000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE distributions
         SET analytics_next_sync_at = NULL, comments_next_sync_at = NULL
         WHERE id <> $1`,
        [distributionId],
      );
      await client.query(
        `UPDATE distributions
         SET analytics_next_sync_at = now() - INTERVAL '1 second',
             analytics_sync_event_id = NULL,
             analytics_lease_expires_at = NULL,
             analytics_attempt_count = 0,
             comments_next_sync_at = NULL, updated_at = now()
         WHERE id = $1`,
        [distributionId],
      );
      await client.query(
        `UPDATE platform_accounts
         SET connection_status = 'connected',
             token_expires_at = now() + INTERVAL '1 day',
             token_refresh_next_attempt_at = NULL
         WHERE id = '50000000-0000-4000-8000-000000000001'`,
      );
    });
    const registry = youtubeSyncRegistry(
      async () => ({ items: [] }),
      async () => ({ items: [] }),
      async () => ({
        accessToken: "unused",
        expiresAt: "2026-09-19T12:00:00Z",
        scopes: [],
      }),
    );
    const failingEnv = {
      ...env,
      ANALYTICS_QUEUE: fakeQueue({
        sendBatch: vi.fn(async () => {
          throw new Error("queue failed at https://signed.example/private");
        }),
      }),
    } satisfies AutomationEnv;

    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(failingEnv, { providerRegistry: registry }),
          integrationJobLayer(failingEnv, registry),
        ),
      ),
    ).resolves.toEqual({ analytics: 0, comments: 0, token_refresh: 0 });
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        analytics_last_error: string;
        analytics_lease_expires_at: Date | null;
        analytics_next_sync_at: Date;
        analytics_sync_event_id: string | null;
      }>(
        `SELECT analytics_last_error, analytics_lease_expires_at,
                analytics_next_sync_at, analytics_sync_event_id
         FROM distributions WHERE id = $1`,
        [distributionId],
      );
      expect(result.rows[0]).toMatchObject({
        analytics_lease_expires_at: null,
        analytics_sync_event_id: null,
      });
      expect(result.rows[0]!.analytics_next_sync_at).toBeInstanceOf(Date);
      expect(result.rows[0]!.analytics_last_error).toContain("[REDACTED_URL]");
      expect(result.rows[0]!.analytics_last_error).not.toContain("private");
    });
  });

  it("marks invalid-grant refreshes for one reconnect notification", async () => {
    const accountId = "50000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE distributions
         SET analytics_next_sync_at = NULL, comments_next_sync_at = NULL`,
      );
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'refresh-access-old',
             refresh_token = 'refresh-secret-old',
             token_expires_at = now() + INTERVAL '1 day',
             connection_status = 'connected',
             token_refresh_next_attempt_at = now() - INTERVAL '1 second',
             token_refresh_event_id = NULL,
             token_refresh_lease_expires_at = NULL,
             token_refresh_attempt_count = 0,
             reconnect_notified_at = NULL, updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });
    const registry = youtubeSyncRegistry(
      async () => ({ items: [] }),
      async () => ({ items: [] }),
      async () => {
        throw new ProviderAdapterError(
          classifyProviderFailure({ code: "invalid_grant", status: 401 }),
        );
      },
    );
    const tokenMessages: unknown[] = [];
    const refreshEnv = {
      ...env,
      TOKEN_REFRESH_QUEUE: fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          for (const entry of batch) tokenMessages.push(entry.body);
        }),
      }),
    } satisfies AutomationEnv;

    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(refreshEnv, { providerRegistry: registry }),
          integrationJobLayer(refreshEnv, registry),
        ),
      ),
    ).resolves.toEqual({ analytics: 0, comments: 0, token_refresh: 1 });
    await expect(
      Effect.runPromise(
        Effect.provide(
          processProviderSyncMessage(
            refreshEnv,
            tokenMessages[0] as Parameters<typeof processProviderSyncMessage>[1],
            {
              decryptToken: async (value) => value,
              now: () => new Date(),
              providerRegistry: registry,
              random: () => 1,
            },
          ),
          integrationJobLayer(refreshEnv, registry),
        ),
      ),
    ).resolves.toBe("processed");
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        connection_status: string;
        reconnect_notified_at: Date;
        token_refresh_last_error: string;
        token_refresh_next_attempt_at: Date | null;
      }>(
        `SELECT connection_status, reconnect_notified_at,
                token_refresh_last_error, token_refresh_next_attempt_at
         FROM platform_accounts WHERE id = $1`,
        [accountId],
      );
      expect(result.rows[0]).toMatchObject({
        connection_status: "reconnect_required",
        token_refresh_last_error: "auth:invalid_grant",
        token_refresh_next_attempt_at: null,
      });
      expect(result.rows[0]!.reconnect_notified_at).toBeInstanceOf(Date);
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'local-only-not-a-provider-credential',
             refresh_token = NULL, token_expires_at = NULL,
             connection_status = 'connected',
             token_refresh_next_attempt_at = NULL,
             token_refresh_event_id = NULL,
             token_refresh_lease_expires_at = NULL,
             token_refresh_attempt_count = 0,
             token_refresh_last_error = NULL,
             reconnect_notified_at = NULL, updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });
  });
  it("recovers lost and beyond-horizon provider sync triggers through hourly sweep", async () => {
    const distributionId = "93000000-0000-4000-8000-000000000091";
    const accountId = "50000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await seedDistributionPost(client, {
        postId: postIdForDistribution(distributionId),
        target: { platformAccountId: accountId },
      });
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, platform_post_id, published_at,
            analytics_next_sync_at, analytics_sync_event_id,
            comments_next_sync_at, comments_sync_event_id,
            updated_at)
         VALUES
           ($1, $2, $4,
            $5,
            $3, 'youtube', 'published', 'yt-post-91', now() - INTERVAL '1 day',
            now() - INTERVAL '10 minutes', '00000000-0000-4000-8000-000000000092',
            now() + INTERVAL '2 hours', NULL,
            now())
         ON CONFLICT (id) DO UPDATE
         SET status = 'published', platform_post_id = 'yt-post-91',
             analytics_next_sync_at = now() - INTERVAL '10 minutes',
             analytics_sync_event_id = '00000000-0000-4000-8000-000000000092',
             analytics_lease_expires_at = NULL,
             comments_next_sync_at = now() + INTERVAL '2 hours',
             comments_sync_event_id = NULL,
             comments_lease_expires_at = NULL,
             updated_at = now()`,
        [
          distributionId,
          organizationId,
          accountId,
          seededAlphaProfileId,
          postIdForDistribution(distributionId),
        ],
      );
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'enc-token',
             token_expires_at = now() + INTERVAL '10 days',
             connection_status = 'connected',
             token_refresh_next_attempt_at = now() - INTERVAL '10 minutes',
             token_refresh_event_id = '00000000-0000-4000-8000-000000000093',
             token_refresh_lease_expires_at = NULL,
             token_refresh_attempt_count = 0,
             updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });

    const analyticsBatches: unknown[] = [];
    const commentsBatches: unknown[] = [];
    const tokenBatches: unknown[] = [];
    const sweepEnv = {
      ...env,
      ANALYTICS_QUEUE: fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          analyticsBatches.push(...batch);
        }),
      }),
      COMMENTS_QUEUE: fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          commentsBatches.push(...batch);
        }),
      }),
      TOKEN_REFRESH_QUEUE: fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          tokenBatches.push(...batch);
        }),
      }),
    } satisfies AutomationEnv;

    const registry = youtubeSyncRegistry(
      async () => ({ items: [] }),
      async () => ({ items: [] }),
      async () => ({
        accessToken: "new-access",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        refreshToken: "new-refresh",
        scopes: [],
      }),
    );

    const sweepResult = await Effect.runPromise(
      Effect.provide(
        sweepDueProviderJobs(sweepEnv, { providerRegistry: registry }),
        integrationJobLayer(sweepEnv, registry),
      ),
    );

    expect(sweepResult.analytics).toBeGreaterThanOrEqual(1);
    expect(sweepResult.comments).toBeGreaterThanOrEqual(1);
    expect(sweepResult.token_refresh).toBeGreaterThanOrEqual(1);

    expect(analyticsBatches.length).toBeGreaterThanOrEqual(1);
    const analyticsItem = analyticsBatches[0] as {
      body: { event_id: string; target_id: string; workload: string };
      delaySeconds?: number;
    };
    expect(analyticsItem.body.workload).toBe("analytics");
    expect(analyticsItem.body.target_id).toBe(distributionId);
    expect(analyticsItem.body.event_id).not.toBe("00000000-0000-4000-8000-000000000092");

    expect(commentsBatches.length).toBeGreaterThanOrEqual(1);
    const commentsItem = commentsBatches[0] as {
      body: { event_id: string; target_id: string; workload: string };
      delaySeconds?: number;
    };
    expect(commentsItem.body.workload).toBe("comments");
    expect(commentsItem.body.target_id).toBe(distributionId);
    expect(commentsItem.delaySeconds).toBeGreaterThan(7_100);
    expect(commentsItem.delaySeconds).toBeLessThanOrEqual(7_200);

    await runSystemTransaction(env, async (client) => {
      await client.query("DELETE FROM distributions WHERE id = $1", [distributionId]);
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'local-only-not-a-provider-credential',
             updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });
  });

  it("stops scheduling analytics past the terminal age while keeping recent work and collected snapshots", async () => {
    const pastThresholdId = "93000000-0000-4000-8000-000000000148";
    const recentId = "93000000-0000-4000-8000-000000000149";
    const accountId = "50000000-0000-4000-8000-000000000001";
    const terminalAgeDays = `${analyticsTerminalAgeSeconds / 86_400} days`;
    await runSystemTransaction(env, async (client) => {
      await client.query(
        `UPDATE distributions
         SET analytics_next_sync_at = NULL, comments_next_sync_at = NULL`,
      );
      for (const distributionId of [pastThresholdId, recentId]) {
        await seedDistributionPost(client, {
          postId: postIdForDistribution(distributionId),
          target: { platformAccountId: accountId },
        });
      }
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id,
            platform, status, platform_post_id, published_at,
            analytics_next_sync_at, analytics_sync_event_id,
            analytics_attempt_count, comments_next_sync_at, updated_at)
         SELECT input.id, $1, $6,
                input.post,
                $2, 'youtube', 'published', input.platform_post,
                now() - input.age, now() - INTERVAL '1 second',
                NULL, 0, NULL, now()
         FROM (VALUES
                 ($3::uuid, 'yt-post-148', ($5::interval + INTERVAL '1 day'), $7::uuid),
                 ($4::uuid, 'yt-post-149', INTERVAL '2 hours', $8::uuid)
               ) AS input(id, platform_post, age, post)
         ON CONFLICT (id) DO UPDATE
         SET status = 'published',
             platform_post_id = EXCLUDED.platform_post_id,
             published_at = EXCLUDED.published_at,
             analytics_cursor = NULL,
             analytics_next_sync_at = EXCLUDED.analytics_next_sync_at,
             analytics_sync_event_id = NULL,
             analytics_lease_expires_at = NULL,
             analytics_attempt_count = 0,
             comments_next_sync_at = NULL,
             updated_at = now()`,
        [
          organizationId,
          accountId,
          pastThresholdId,
          recentId,
          terminalAgeDays,
          seededAlphaProfileId,
          postIdForDistribution(pastThresholdId),
          postIdForDistribution(recentId),
        ],
      );
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'enc-token', connection_status = 'connected',
             token_expires_at = now() + INTERVAL '10 days',
             token_refresh_next_attempt_at = NULL, updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
      await client.query(
        `UPDATE platform_accounts SET token_refresh_next_attempt_at = NULL
         WHERE id <> $1`,
        [accountId],
      );
    });

    const analyticsMessages: Parameters<typeof processProviderSyncMessage>[1][] = [];
    const syncEnv = {
      ...env,
      ANALYTICS_QUEUE: fakeQueue({
        sendBatch: vi.fn(async (batch: Iterable<MessageSendRequest<unknown>>) => {
          for (const entry of batch) {
            analyticsMessages.push(entry.body as Parameters<typeof processProviderSyncMessage>[1]);
          }
        }),
      }),
    } satisfies AutomationEnv;
    const registry = youtubeSyncRegistry(
      async (_context, _credentials, lookup) => ({
        items: [
          {
            comments: 4,
            impressions: 0,
            likes: 40,
            providerPostId: lookup.providerPostId ?? "",
            reach: 0,
            recordedAt: new Date().toISOString(),
            shares: 5,
            views: 500,
            watchTimeSeconds: 0,
          },
        ],
      }),
      async () => ({ items: [] }),
      async () => ({
        accessToken: "unused",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: [],
      }),
    );
    const dependencies = {
      decryptToken: async () => "provider-access",
      now: () => new Date(),
      providerRegistry: registry,
      random: () => 1,
    };

    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(syncEnv, { providerRegistry: registry }),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toMatchObject({ analytics: 2 });
    const claimed = analyticsMessages.splice(0);
    expect(claimed).toHaveLength(2);
    for (const message of claimed) {
      await expect(
        Effect.runPromise(
          Effect.provide(
            processProviderSyncMessage(syncEnv, message, dependencies),
            integrationJobLayer(syncEnv, registry),
          ),
        ),
      ).resolves.toBe("processed");
    }

    expect(analyticsMessages.map((message) => message.target_id)).toEqual([recentId]);

    await runSystemTransaction(env, async (client) => {
      const rows = await client.query<{
        analytics_last_synced_at: Date | null;
        analytics_lease_expires_at: Date | null;
        analytics_next_sync_at: Date | null;
        analytics_sync_event_id: string | null;
        id: string;
        snapshots: number;
      }>(
        `SELECT distribution.id, distribution.analytics_next_sync_at,
                distribution.analytics_sync_event_id::text
                  AS analytics_sync_event_id,
                distribution.analytics_lease_expires_at,
                distribution.analytics_last_synced_at,
                (SELECT COUNT(*)::int FROM analytics_snapshots AS snapshot
                  WHERE snapshot.distribution_id = distribution.id) AS snapshots
         FROM distributions AS distribution
         WHERE distribution.id = ANY($1::uuid[])
         ORDER BY distribution.id`,
        [[pastThresholdId, recentId]],
      );
      const [pastThreshold, recent] = rows.rows;
      expect(pastThreshold).toMatchObject({
        analytics_lease_expires_at: null,
        analytics_next_sync_at: null,
        analytics_sync_event_id: null,
        id: pastThresholdId,
        snapshots: 1,
      });
      expect(pastThreshold?.analytics_last_synced_at).toBeInstanceOf(Date);
      expect(recent).toMatchObject({ id: recentId, snapshots: 1 });
      expect(recent?.analytics_next_sync_at).toBeInstanceOf(Date);
      expect(recent?.analytics_sync_event_id).toEqual(expect.any(String));
    });

    analyticsMessages.splice(0);
    await expect(
      Effect.runPromise(
        Effect.provide(
          sweepDueProviderJobs(syncEnv, { providerRegistry: registry }),
          integrationJobLayer(syncEnv, registry),
        ),
      ),
    ).resolves.toMatchObject({ analytics: 0 });
    expect(analyticsMessages).toHaveLength(0);

    await runSystemTransaction(env, async (client) => {
      await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [
        [pastThresholdId, recentId],
      ]);
      await client.query(
        `UPDATE platform_accounts
         SET access_token = 'local-only-not-a-provider-credential',
             updated_at = now()
         WHERE id = $1`,
        [accountId],
      );
    });
  });

  it("records provider reply evidence and deduplicates delivery", async () => {
    const eventId = "automation-integration-reply-success";
    const commentId = "80000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await client.query("DELETE FROM provider_operations WHERE comment_id = $1", [commentId]);
      await client.query("DELETE FROM async_job_events WHERE event_key = $1", [
        `outbox:${eventId}`,
      ]);
      await client.query(
        `UPDATE comments
         SET reply_text = 'Integration reply', reply_status = 'queued',
             replied = false, reply_error = NULL, reply_attempted_at = now(),
             reply_provider_operation_id = NULL,
             reply_provider_post_id = NULL, reply_attempt_count = 0,
             reply_reconciliation_attempt_count = 0,
             reply_lease_expires_at = NULL, updated_at = now()
         WHERE id = $1 AND org_id = $2`,
        [commentId, organizationId],
      );
    });
    const message = {
      ...outboxMessage(eventId, commentId, "comment.reply.requested"),
      payload: { comment_id: commentId },
    } as const;
    const reply = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "reply-container-success",
      providerPostId: "reply-post-success",
    }));
    const dependencies = {
      decryptToken: async (value: string) => `decrypted:${value}`,
      providerRegistry: youtubeReplyRegistry(reply),
    };

    await expect(
      Effect.runPromise(
        Effect.provide(
          processReplyMessage(env, message, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    await expect(
      Effect.runPromise(
        Effect.provide(
          processReplyMessage(env, message, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("skipped");
    expect(reply).toHaveBeenCalledOnce();
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        event_outcome: string;
        operation_status: string;
        provider_operation_id: string;
        provider_post_id: string;
        replied: boolean;
        reply_error: string | null;
        reply_status: string;
      }>(
        `SELECT comment.replied, comment.reply_status,
                comment.reply_error,
                comment.reply_provider_operation_id AS provider_operation_id,
                comment.reply_provider_post_id AS provider_post_id,
                event.outcome AS event_outcome,
                operation.status AS operation_status
         FROM comments AS comment
         JOIN async_job_events AS event
           ON event.event_key = $2
         JOIN provider_operations AS operation
           ON operation.comment_id = comment.id
         WHERE comment.id = $1`,
        [commentId, `outbox:${eventId}`],
      );
      expect(result.rows[0]).toEqual({
        event_outcome: "succeeded",
        operation_status: "succeeded",
        provider_operation_id: "reply-container-success",
        provider_post_id: "reply-post-success",
        replied: true,
        reply_error: null,
        reply_status: "succeeded",
      });
    });
  });

  it("reconciles an ambiguous reply without posting twice", async () => {
    const eventId = "automation-integration-reply-reconcile";
    const commentId = "80000000-0000-4000-8000-000000000001";
    await runSystemTransaction(env, async (client) => {
      await client.query("DELETE FROM provider_operations WHERE comment_id = $1", [commentId]);
      await client.query("DELETE FROM async_job_events WHERE event_key = $1", [
        `outbox:${eventId}`,
      ]);
      await client.query(
        `UPDATE comments
         SET reply_text = 'Ambiguous integration reply',
             reply_status = 'queued', replied = false, reply_error = NULL,
             reply_provider_operation_id = NULL,
             reply_provider_post_id = NULL, reply_attempt_count = 0,
             reply_reconciliation_attempt_count = 0,
             reply_lease_expires_at = NULL, updated_at = now()
         WHERE id = $1 AND org_id = $2`,
        [commentId, organizationId],
      );
    });
    const message = {
      ...outboxMessage(eventId, commentId, "comment.reply.requested"),
      payload: { comment_id: commentId },
    } as const;
    const reply = vi.fn(async () => ({
      failure: {
        classification: "ambiguous" as const,
        code: "reply_publish_ambiguous",
        message: "safe placeholder",
        retryable: false,
      },
      outcome: "unknown" as const,
      providerOperationId: "reply-container-reconcile",
    }));
    const lookupPublication = vi.fn(async () => ({
      result: {
        outcome: "confirmed_success" as const,
        providerOperationId: "reply-container-reconcile",
        providerPostId: "reply-post-reconciled",
      },
      state: "published" as const,
    }));
    const dependencies = {
      decryptToken: async (value: string) => `decrypted:${value}`,
      providerRegistry: youtubeReplyRegistry(reply, lookupPublication),
    };

    const failure = await Effect.runPromise(
      Effect.provide(
        Effect.flip(processReplyMessage(env, message, dependencies)),
        integrationJobLayer(env, dependencies.providerRegistry),
      ),
    );
    expect(failure).toBeInstanceOf(RetryableJobError);
    expect(failure).toMatchObject({ cause: "RetryableReplyError" });
    await expect(
      Effect.runPromise(
        Effect.provide(
          processReplyMessage(env, message, dependencies),
          integrationJobLayer(env, dependencies.providerRegistry),
        ),
      ),
    ).resolves.toBe("processed");
    expect(reply).toHaveBeenCalledOnce();
    expect(lookupPublication).toHaveBeenCalledOnce();
    await runSystemTransaction(env, async (client) => {
      const result = await client.query<{
        reply_attempt_count: number;
        reply_provider_post_id: string;
        reply_reconciliation_attempt_count: number;
        reply_status: string;
      }>(
        `SELECT reply_status, reply_provider_post_id,
                reply_attempt_count, reply_reconciliation_attempt_count
         FROM comments WHERE id = $1`,
        [commentId],
      );
      expect(result.rows[0]).toEqual({
        reply_attempt_count: 1,
        reply_provider_post_id: "reply-post-reconciled",
        reply_reconciliation_attempt_count: 1,
        reply_status: "succeeded",
      });
    });
  });

  it("publishes from the authenticated API through PostgreSQL and the outbox Queue", async () => {
    const idempotencyKey = "automation-integration-black-box-publish";
    const queuedMessages: OutboxMessage[] = [];
    const queueSend = vi.fn(async (batch: { body: unknown }[]) => {
      for (const entry of batch) queuedMessages.push(entry.body as OutboxMessage);
    });
    const publish = vi.fn(async () => ({
      outcome: "confirmed_success" as const,
      providerOperationId: "black-box-operation",
      providerPostId: "black-box-post",
      providerUrl: "https://provider.example/posts/black-box-post",
    }));
    const registry = youtubeRegistry(publish);
    const app = createApiApp({
      coreService: createCoreApiService(registry.capabilities()),
      providerRegistry: registry,
      resolveActor: async () => ({
        authUserId: "auth_user_local_alpha",
        claims: {
          organizationId,
          organizationRole: "admin",
          subject: "auth_user_local_alpha",
          userId,
        },
        displayName: "Alpha Creator",
        email: "alpha@meltiply.local",
        isInstallationOwner: false,
        role: "admin",
        userId,
        workspace: {
          id: organizationId,
          name: "Alpha Studio",
          slug: "alpha-studio",
        },
      }),
      verifyJwtToken: async () => alphaIdentity,
    });
    const automationEnv = {
      ...env,
      YOUTUBE_PUBLISH_QUEUE: fakeQueue({
        sendBatch: (batch) => queueSend([...batch]),
      }),
    } satisfies AutomationEnv;
    let distributionId: string | undefined;
    let postId: string | undefined;

    try {
      const created = await app.request(
        "/api/v1/posts",
        {
          body: JSON.stringify({
            attachment_ids: [seededAlphaAssetId],
            brand_profile_id: seededAlphaProfileId,
            default_text: "Black-box integration caption",
            title: "Black-box integration post",
          }),
          headers: {
            Authorization: bearerAuthorization,
            "Content-Type": "application/json",
            "Idempotency-Key": `${idempotencyKey}-post`,
          },
          method: "POST",
        },
        apiEnv,
      );
      expect(created.status).toBe(201);
      const createdBody: unknown = await created.json();
      const createdPost = createdBody as { id: string };
      postId = createdPost.id;

      const accepted = await app.request(
        `/api/v1/posts/${postId}/schedule`,
        {
          body: JSON.stringify({
            brand_profile_id: seededAlphaProfileId,
            scheduled_at: null,
            targets: [
              {
                attachment_ids: [seededAlphaAssetId],
                description_override: "Black-box integration description",
                hashtags: ["blackbox"],
                platform_account_id: "50000000-0000-4000-8000-000000000001",
                provider_options: { youtube: { made_for_kids: false, privacy_status: "public" } },
                title_override: "Black-box integration title",
              },
            ],
          }),
          headers: {
            Authorization: bearerAuthorization,
            "Content-Type": "application/json",
            "Idempotency-Key": `${idempotencyKey}-schedule`,
            "X-Request-ID": "black-box-request",
          },
          method: "POST",
        },
        apiEnv,
      );
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get("X-Request-ID")).toBe("black-box-request");
      const scheduledBody: unknown = await accepted.json();
      const scheduledPost = scheduledBody as {
        distributions: { id: string; status: string }[];
      };
      const scheduled = scheduledPost.distributions[0];
      expect(scheduled?.status).toBe("queued");
      distributionId = scheduled?.id;

      await runSystemTransaction(env, (client) =>
        client.query(
          `UPDATE outbox_events
           SET available_at = '2000-01-01T00:00:00Z'
           WHERE aggregate_id = $1
             AND topic = 'distribution.publish.requested'`,
          [distributionId],
        ),
      );
      await runRelay(automationEnv, 100);
      const publicationMessage = queuedMessages.find(
        (message) => message.aggregate_id === distributionId,
      );
      if (!publicationMessage) {
        throw new Error("The scheduled Distribution did not reach its publish Queue");
      }

      await expect(
        Effect.runPromise(
          Effect.provide(
            processDistributionMessage(automationEnv, publicationMessage, {
              decryptToken: async () => "black-box-access-token",
              mediaFor: async (request) => ({
                contentType: request.contentType,
                fileSize: request.fileSize,
                mode: "remote_ingest",
                url: "https://r2.example/black-box-signed-object",
              }),
              providerRegistry: registry,
            }),
            integrationJobLayer(automationEnv, registry),
          ),
        ),
      ).resolves.toBe("processed");
      expect(publish).toHaveBeenCalledOnce();

      const completed = await app.request(
        `/api/v1/distributions/${distributionId}`,
        {
          headers: { Authorization: bearerAuthorization },
        },
        apiEnv,
      );
      expect(completed.status).toBe(200);
      await expect(completed.json()).resolves.toMatchObject({
        id: distributionId,
        platform_post_id: "black-box-post",
        platform_url: "https://provider.example/posts/black-box-post",
        status: "published",
      });

      const durableEvidence = await runSystemTransaction(env, (client) =>
        client.query<{
          event_outcome: string;
          operation_status: string;
          outbox_state: string;
        }>(
          `SELECT event.outcome AS event_outcome,
                  operation.status AS operation_status,
                  outbox.state AS outbox_state
           FROM outbox_events AS outbox
           JOIN async_job_events AS event
             ON event.event_key = 'outbox:' || outbox.id::text
           JOIN provider_operations AS operation
             ON operation.distribution_id = outbox.aggregate_id
           WHERE outbox.aggregate_id = $1`,
          [distributionId],
        ),
      );
      expect(durableEvidence.rows).toEqual([
        {
          event_outcome: "succeeded",
          operation_status: "succeeded",
          outbox_state: "published",
        },
      ]);
    } finally {
      await runSystemTransaction(env, async (client) => {
        const resolvedPostId =
          postId ??
          (
            await client.query<{ id: string | null }>(
              `SELECT response_body->>'id' AS id
               FROM idempotency_keys
               WHERE idempotency_key = $1`,
              [`${idempotencyKey}-post`],
            )
          ).rows[0]?.id;
        const ids = distributionId
          ? [distributionId]
          : (
              await client.query<{ id: string | null }>(
                `SELECT (response_body->'distributions'->0)->>'id' AS id
                 FROM idempotency_keys
                 WHERE idempotency_key = $1`,
                [`${idempotencyKey}-schedule`],
              )
            ).rows
              .map((row) => row.id)
              .filter((id): id is string => id !== null);
        if (ids.length > 0) {
          await client.query("DELETE FROM async_job_events WHERE aggregate_id = ANY($1::uuid[])", [
            ids,
          ]);
          await client.query(
            "DELETE FROM provider_operations WHERE distribution_id = ANY($1::uuid[])",
            [ids],
          );
          await client.query("DELETE FROM outbox_events WHERE aggregate_id = ANY($1::uuid[])", [
            ids,
          ]);
          await client.query("DELETE FROM distributions WHERE id = ANY($1::uuid[])", [ids]);
          await client.query(
            `UPDATE usage_records
             SET distributions = GREATEST(distributions - $2, 0),
                 updated_at = now()
             WHERE org_id = $1 AND period = to_char(now(), 'YYYY-MM')`,
            [organizationId, ids.length],
          );
        }
        if (resolvedPostId) {
          await client.query("DELETE FROM posts WHERE id = $1", [resolvedPostId]);
        }
        const cleanupKeys = [
          idempotencyKey,
          `${idempotencyKey}-post`,
          `${idempotencyKey}-schedule`,
        ];
        await client.query("DELETE FROM idempotency_keys WHERE idempotency_key = ANY($1::text[])", [
          cleanupKeys,
        ]);
      });
    }
  });
});
