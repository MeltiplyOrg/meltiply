import type { EffectTransactionClient } from "@meltiply/database";
import { Cause, Effect, Exit } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

const { withSystemTransactionEffect } = vi.hoisted(() => ({
  withSystemTransactionEffect: vi.fn(),
}));

vi.mock("../src/database", () => ({ withSystemTransactionEffect }));

import {
  failAssetInTransaction,
  produceRendition,
  profileForAsset,
  releaseStaleProcessingStaging,
} from "../src/asset-processing";
import {
  assetWorkflowProduceStepConfig,
  assetWorkflowStepConfig,
  assetWorkflowStepNames,
  processAssetMediaMessage,
  runAssetProcessingSteps,
  type AssetWorkflowStepRunner,
} from "../src/asset-workflow-runtime";
import { rearmStuckAssetJobs } from "../src/assets";
import type { AutomationEnv } from "../src/env";
import {
  isAssetWorkflowPayload,
  type AssetWorkflowPayload,
  type OutboxMessage,
} from "../src/messages";
import { PROCESSOR_CONTAINER_TIMEOUT_MS } from "../src/native-processor";
import { workloadSettings } from "../src/queue-workloads";
import { logRecords } from "./log-records";
import { fakeObjectStore, fakeTransactionClient, type FakeQueryHandler } from "./test-doubles";

const baseEnv: AutomationEnv = { ENVIRONMENT: "test", VERSION: "test" };

function mockQueries(handler: FakeQueryHandler) {
  withSystemTransactionEffect.mockImplementation(
    (_env: AutomationEnv, operation: (client: EffectTransactionClient) => Effect.Effect<unknown>) =>
      operation(fakeTransactionClient(handler)),
  );
}

function assetMessage(): OutboxMessage {
  return {
    aggregate_id: "asset",
    event_id: "event-1",
    organization_id: "org",
    payload: { asset_id: "asset" },
    topic: "asset.processing.requested",
    type: "outbox.event",
    version: 1,
  };
}

describe("asset processing", () => {
  it("marks an unsupported asset type failed as a terminal outcome without defecting", async () => {
    const statements: string[] = [];
    const values: unknown[] = [];
    const query = vi.fn((sql: string, params?: readonly unknown[]) => {
      statements.push(sql);
      values.push(...(params ?? []));
      return Effect.succeed({
        rows: [
          {
            asset_type: "document",
            brand_profile_id: "profile",
            file_size: 10,
            id: "asset",
            mime_type: "application/pdf",
            org_id: "org",
            source_etag: null,
            source_sha256: null,
            status: "processing",
          },
        ],
      });
    });
    mockQueries(query);

    const exit = await Effect.runPromiseExit(
      processAssetMediaMessage(baseEnv, fakeObjectStore(), assetMessage()),
    );

    expect(Exit.isSuccess(exit) && exit.value).toBe("processed");
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(false);
    expect(statements.some((sql) => sql.includes("failure_code"))).toBe(true);
    expect(values).toContain("unsupported_asset_type");
  });

  it("skips assets that are no longer processing and marks missing media types failed", async () => {
    mockQueries(() =>
      Effect.succeed({
        rows: [{ id: "asset", status: "ready" }],
      }),
    );
    await expect(
      Effect.runPromise(processAssetMediaMessage(baseEnv, fakeObjectStore(), assetMessage())),
    ).resolves.toBe("skipped");

    const values: unknown[] = [];
    mockQueries((_sql, params) => {
      values.push(...(params ?? []));
      return Effect.succeed({
        rows: [
          {
            asset_type: "image",
            brand_profile_id: "profile",
            file_size: 10,
            id: "asset",
            mime_type: null,
            org_id: "org",
            source_etag: null,
            source_sha256: null,
            status: "processing",
          },
        ],
      });
    });
    await expect(
      Effect.runPromise(processAssetMediaMessage(baseEnv, fakeObjectStore(), assetMessage())),
    ).resolves.toBe("processed");
    expect(values).toContain("declared_media_type_missing");
  });

  it("marks asset failure, supersedes reservations, and arms the orphan clock in one transaction", async () => {
    const statements: string[] = [];
    const client = fakeTransactionClient((sql) => {
      statements.push(sql);
      return Effect.succeed({ rowCount: 1, rows: [] });
    });

    await Effect.runPromise(
      failAssetInTransaction(client, "asset-1", undefined, {
        code: "declared_media_type_missing",
        message: "Missing type",
      }),
    );
    expect(statements.some((sql) => sql.includes("orphan_delete_after"))).toBe(true);
    expect(
      statements.some((sql) => sql.includes("WHERE asset_id = $1 AND status = 'processing'")),
    ).toBe(true);

    statements.length = 0;
    await Effect.runPromise(
      failAssetInTransaction(
        client,
        "asset-1",
        { objectId: "obj-1", renditionId: "rend-1" },
        { code: "processing_failed", message: "Failed" },
      ),
    );
    expect(statements.some((sql) => sql.includes("WHERE id = $1 AND status = 'processing'"))).toBe(
      true,
    );
  });

  it("reclaims stale processing staging objects concurrently and settles only confirmed deletes", async () => {
    const deleted: string[] = [];
    const settledIds: unknown[][] = [];
    mockQueries((sql, values) => {
      if (sql.includes("RETURNING id, r2_key")) {
        return Effect.succeed({
          rows: [
            { id: "obj-1", r2_key: "staging/org/asset/1" },
            { id: "obj-2", r2_key: "staging/org/asset/2" },
          ],
        });
      }
      settledIds.push(values ? [...values] : []);
      return Effect.succeed({ rows: [{ deleted_objects: 1, released_bytes: 100 }] });
    });
    const store = fakeObjectStore({
      delete: vi.fn(async (key: string) => {
        if (key.endsWith("/2")) throw new Error("transient storage error");
        deleted.push(key);
      }),
      head: vi.fn(async (key: string) => ({
        contentType: "video/mp4",
        etag: "e1",
        key,
        size: 100,
        uploadedAt: new Date("2026-08-15T12:00:00Z"),
      })),
    });

    const released = await Effect.runPromise(releaseStaleProcessingStaging(baseEnv, store, 10));
    expect(released).toBe(1);
    expect(deleted).toEqual(["staging/org/asset/1"]);
    expect(settledIds[0]).toEqual([["obj-1"]]);
  });

  it("re-arms stuck asset jobs using the revive conflict clause", async () => {
    const queries: string[] = [];
    mockQueries((sql) => {
      queries.push(sql);
      return Effect.succeed({ rowCount: 2, rows: [] });
    });

    const armed = await Effect.runPromise(rearmStuckAssetJobs(baseEnv));
    expect(armed).toBe(2);
    expect(queries[0]).toContain("SET id = gen_random_uuid()");
  });
});

describe("asset workflow steps", () => {
  const payload: AssetWorkflowPayload = {
    asset_id: "asset",
    event_id: "event-1",
    organization_id: "org",
    type: "asset.workflow",
    version: 1,
  };

  function recordingRunner(recorded: string[]): AssetWorkflowStepRunner {
    return {
      run: (name, _config, step) => {
        recorded.push(name);
        return step();
      },
    };
  }

  it("accepts only asset.workflow payloads with identifier fields", () => {
    expect(isAssetWorkflowPayload(payload)).toBe(true);
    expect(isAssetWorkflowPayload({ ...payload, type: "reply.workflow" })).toBe(false);
    expect(isAssetWorkflowPayload({ ...payload, asset_id: 42 })).toBe(false);
    expect(isAssetWorkflowPayload({ ...payload, version: 2 })).toBe(false);
    expect(isAssetWorkflowPayload(null)).toBe(false);
  });

  it("keeps the queue retry policy and gives the processor step room to finish", () => {
    const settings = workloadSettings("asset-processing");
    expect(assetWorkflowStepConfig.retries.limit).toBe(settings.maxRetries);
    expect(assetWorkflowStepConfig.retries.delay).toBe(`${settings.retryDelay} seconds`);
    expect(assetWorkflowProduceStepConfig.retries.limit).toBe(settings.maxRetries);
    expect(assetWorkflowProduceStepConfig.timeout).toBe("20 minutes");
    expect(PROCESSOR_CONTAINER_TIMEOUT_MS).toBeLessThan(20 * 60 * 1000);
    expect(Object.values(assetWorkflowStepNames)).toHaveLength(
      new Set(Object.values(assetWorkflowStepNames)).size,
    );
  });

  it("marks a terminal source failure in its own step and stops", async () => {
    const statements: string[] = [];
    mockQueries((sql) => {
      statements.push(sql);
      return Effect.succeed({
        rows: [
          {
            asset_type: "document",
            brand_profile_id: "profile",
            file_size: 10,
            id: "asset",
            mime_type: "application/pdf",
            org_id: "org",
            source_etag: null,
            source_sha256: null,
            status: "processing",
          },
        ],
      });
    });
    const recorded: string[] = [];
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const outcome = await Effect.runPromise(
      runAssetProcessingSteps(
        recordingRunner(recorded),
        baseEnv,
        fakeObjectStore(),
        payload,
        "asset-event-1",
      ),
    );

    expect(outcome).toMatchObject({ code: "unsupported_asset_type", outcome: "failed" });
    expect(recorded).toEqual([
      assetWorkflowStepNames.claim,
      assetWorkflowStepNames.resolve,
      assetWorkflowStepNames.markFailed,
    ]);
    expect(
      statements.some(
        (sql) =>
          sql.includes("UPDATE assets") &&
          sql.includes("updated_at = now()") &&
          sql.includes("org_id = $2"),
      ),
    ).toBe(true);
    expect(logRecords(errorLog)).toContainEqual(
      expect.objectContaining({
        context: expect.objectContaining({
          error_code: "unsupported_asset_type",
          event: "asset_workflow_completed",
          outcome: "failed",
        }),
        level: "error",
      }),
    );
    errorLog.mockRestore();
  });

  it("finishes the lease failed when a claimed step fails retryably", async () => {
    const values: unknown[] = [];
    mockQueries((sql, params) => {
      values.push(...(params ?? []));
      if (sql.includes("FROM assets")) {
        return Effect.succeed({
          rows: [
            {
              asset_type: "image",
              brand_profile_id: "profile",
              file_size: 10,
              id: "asset",
              mime_type: "image/png",
              org_id: "org",
              source_etag: null,
              source_sha256: null,
              status: "processing",
            },
          ],
        });
      }
      return Effect.succeed({
        rows: [
          {
            bytes: 100,
            content_type: "image/png",
            etag: null,
            id: "obj-1",
            r2_key: "staging/obj-1",
            reserved_bytes: null,
            sha256: null,
            status: "writing",
          },
        ],
      });
    });
    const recorded: string[] = [];
    const store = fakeObjectStore({
      head: async () => {
        throw new Error("storage unavailable");
      },
    });

    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exit = await Effect.runPromiseExit(
      runAssetProcessingSteps(recordingRunner(recorded), baseEnv, store, payload, "asset-event-1"),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(recorded).toEqual([
      assetWorkflowStepNames.claim,
      assetWorkflowStepNames.resolve,
      assetWorkflowStepNames.finish,
    ]);
    expect(values).toContain("failed");
    expect(values).toContain("Object storage did not answer the verification read.");
    expect(logRecords(errorLog)).toContainEqual(
      expect.objectContaining({
        context: expect.objectContaining({
          asset_id: "asset",
          error_code: "asset_workflow_step_failed",
          event: "asset_workflow_failed",
          outcome: "failed",
        }),
        level: "error",
        workflow_id: "asset-event-1",
      }),
    );
    errorLog.mockRestore();
  });

  it("restarts the stuck-asset grace clock at produce-attempt entry", async () => {
    const statements: string[] = [];
    mockQueries((sql) => {
      statements.push(sql);
      if (sql.includes("FROM organizations")) {
        return Effect.succeed({ rows: [{ id: "org" }] });
      }
      if (sql.includes("resident_bytes")) {
        return Effect.succeed({ rows: [{ reserved_bytes: "0", resident_bytes: "0" }] });
      }
      if (sql.includes("FROM asset_objects")) {
        return Effect.succeed({
          rows: [
            {
              bytes: null,
              content_type: null,
              duration_sec: null,
              etag: null,
              height: null,
              id: "obj-1",
              r2_key: "staging/obj-1",
              reserved_bytes: 100,
              sha256: null,
              status: "writing",
              width: null,
              write_hold_until: new Date(Date.now() + 60_000),
            },
          ],
        });
      }
      return Effect.succeed({ rows: [] });
    });
    const asset = {
      asset_type: "image",
      brand_profile_id: "profile",
      file_size: 10,
      id: "asset",
      mime_type: "image/png",
      org_id: "org",
      source_etag: null,
      source_sha256: null,
      status: "processing",
    };
    const profile = await Effect.runPromise(profileForAsset(asset));
    const reservation = {
      charged: 100,
      objectId: "obj-1",
      profile: profile.name,
      readyKey: "ready/obj-1",
      renditionId: "rend-1",
      stagingKey: "staging/obj-1",
      writeHoldUntil: Date.now() + 60_000,
    };
    const source = {
      bytes: 10,
      contentType: "image/png",
      key: "original/obj-1",
      objectId: "obj-0",
    };

    const exit = await Effect.runPromiseExit(
      produceRendition(baseEnv, fakeObjectStore(), asset, source, reservation, profile),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(statements[0]).toContain("UPDATE assets");
    expect(statements[0]).toContain("updated_at = now()");
    expect(statements[0]).toContain("status = 'processing'");
  });

  it("finishes skipped without resolving when the asset is no longer processing", async () => {
    mockQueries(() =>
      Effect.succeed({
        rows: [{ id: "asset", org_id: "org", status: "ready" }],
      }),
    );
    const recorded: string[] = [];

    const outcome = await Effect.runPromise(
      runAssetProcessingSteps(
        recordingRunner(recorded),
        baseEnv,
        fakeObjectStore(),
        payload,
        "asset-event-1",
      ),
    );

    expect(outcome).toEqual({ outcome: "skipped" });
    expect(recorded).toEqual([assetWorkflowStepNames.claim, assetWorkflowStepNames.finish]);
  });
});
