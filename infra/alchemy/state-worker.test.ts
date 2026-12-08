import { fileURLToPath } from "node:url";
import { expect } from "bun:test";
import * as Alchemy from "alchemy";
import { inMemoryState } from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import type { OAuthSelectionCandidate, OAuthStateRecord } from "../../packages/contracts/src/index";
import * as Effect from "effect/Effect";

import { parseStageName } from "./stages";
import {
  oauthStateClassName,
  oauthStateDurableObject,
  stateWorkerName,
  stateWorkerResource,
} from "./state-worker";
import { dnsStageSuffix } from "./dns-stage";
import {
  ephemeralWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

const { test, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: "dev_state_harness",
});

const candidate = (id: string, encryptedConnection = `sealed-${id}`): OAuthSelectionCandidate => ({
  account: {
    avatar_url: null,
    display_name: `Page ${id}`,
    id,
    username: null,
  },
  encryptedConnection,
});

const oauthRecord = (org: string, expiresAt = Date.now() + 60_000): OAuthStateRecord => ({
  expires_at: expiresAt,
  organization_id: org,
  provider: "tiktok",
  redirect_path: "/channels",
  user_id: `user-${org}`,
});

const stateHarnessStack = Alchemy.Stack(
  "meltiply-state-harness",
  {
    providers: Cloudflare.providers(),
    state: inMemoryState(),
  },
  Effect.gen(function* () {
    const stageName = yield* Alchemy.Stage;
    const stage = parseStageName(stageName);
    const stateWorker = yield* stateWorkerResource(stage);
    const callerWorker = yield* Cloudflare.Worker("StateCallerWorker", {
      name: `meltiply-state-caller-${stage.stage}`,
      main: fileURLToPath(new URL("./test-fixtures/state-caller-worker.ts", import.meta.url)),
      compatibility: meltiplyWorkerCompatibility,
      workersDev: true,
      env: {
        OAUTH_STATE: oauthStateDurableObject(stateWorker.workerName),
      },
    });
    return { stateWorker, callerWorker };
  }),
);

async function rpc<T>(callerUrl: string, payload: Record<string, unknown>) {
  const response = await fetch(callerUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return {
    status: response.status,
    body: (await response.json()) as T,
  };
}

test(
  "state worker names and parity defaults match managed environments",
  Effect.sync(() => {
    expect(stateWorkerName(parseStageName("staging"))).toBe("meltiply-state");
    expect(stateWorkerName(parseStageName("production"))).toBe("meltiply-state-production");
    expect(stateWorkerName(parseStageName("dev_openbot"))).toBe(
      `meltiply-state-${dnsStageSuffix(parseStageName("dev_openbot"))}`,
    );
    expect(stateWorkerName(parseStageName("pr-42"))).toBe("meltiply-state-pr-42");

    expect(ephemeralWorkersDev(parseStageName("staging"))).toBe(false);
    expect(ephemeralWorkersDev(parseStageName("production"))).toBe(false);
    expect(ephemeralWorkersDev(parseStageName("dev_openbot"))).toEqual({
      enabled: true,
      previewsEnabled: false,
    });
    expect(meltiplyWorkerCompatibility).toEqual({
      date: "2026-11-29",
      flags: ["nodejs_compat"],
    });
    expect(meltiplyWorkerObservability.traces).toEqual({
      enabled: true,
      headSamplingRate: 0.1,
      persist: true,
    });
    const hostDo = oauthStateDurableObject();
    expect(hostDo.className).toBe(oauthStateClassName);
    expect(hostDo.storage).toBe("sqlite");
    expect(hostDo.scriptName).toBeUndefined();
  }),
);

test(
  "deploys StateWorker and OAuthStateCoordinator via Alchemy harness and verifies HTTP + SQLite DO RPC",
  Effect.gen(function* () {
    const deployed = yield* deploy(stateHarnessStack, { stage: "dev_state_harness" });
    try {
      expect(deployed.stateWorker.workerName).toBe(
        `meltiply-state-${dnsStageSuffix(parseStageName("dev_state_harness"))}`,
      );
      const stateUrl = deployed.stateWorker.url;
      const callerUrl = deployed.callerWorker.url;
      expect(typeof stateUrl).toBe("string");
      expect(typeof callerUrl).toBe("string");
      if (!stateUrl || !callerUrl) throw new Error("Expected local workerd URLs");

      // 1. Direct HTTP fetches return the 404 JSON envelope with a fresh request_id per request.
      const readRequestId = (body: unknown): string | undefined => {
        if (typeof body !== "object" || body === null || !("error" in body)) return undefined;
        const { error } = body;
        if (typeof error !== "object" || error === null || !("request_id" in error)) {
          return undefined;
        }
        return typeof error.request_id === "string" ? error.request_id : undefined;
      };
      const expectedNotFoundEnvelope = {
        error: {
          code: "not_found",
          details: [],
          message: "The State Worker has no public HTTP routes.",
          request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          retryable: false,
        },
      };
      const httpResponse = yield* Effect.promise(() => fetch(stateUrl));
      expect(httpResponse.status).toBe(404);
      const httpBody: unknown = yield* Effect.promise(() => httpResponse.json());
      expect(httpBody).toEqual(expectedNotFoundEnvelope);
      const secondHttpResponse = yield* Effect.promise(() => fetch(stateUrl));
      expect(secondHttpResponse.status).toBe(404);
      const secondHttpBody: unknown = yield* Effect.promise(() => secondHttpResponse.json());
      expect(secondHttpBody).toEqual(expectedNotFoundEnvelope);
      expect(readRequestId(secondHttpBody)).not.toBe(readRequestId(httpBody));

      // 2. Single-use OAuth state create + consume.
      const record = oauthRecord("do-consume-once");
      yield* Effect.promise(() =>
        rpc(callerUrl, { op: "create", name: "do-consume-once", state: "state-alpha", record }),
      );
      const firstConsume = yield* Effect.promise(() =>
        rpc<{ result: OAuthStateRecord | null }>(callerUrl, {
          op: "consume",
          name: "do-consume-once",
          state: "state-alpha",
        }),
      );
      expect(firstConsume.status).toBe(200);
      expect(firstConsume.body.result).toEqual(record);
      const secondConsume = yield* Effect.promise(() =>
        rpc<{ result: OAuthStateRecord | null }>(callerUrl, {
          op: "consume",
          name: "do-consume-once",
          state: "state-alpha",
        }),
      );
      expect(secondConsume.body.result).toBeNull();

      // 3. 8-way concurrent consume race admits exactly one winner.
      const raceRecord = oauthRecord("do-consume-race");
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "create",
          name: "do-consume-race",
          state: "state-race",
          record: raceRecord,
        }),
      );
      const race = yield* Effect.promise(() =>
        rpc<{ results: Array<OAuthStateRecord | null> }>(callerUrl, {
          op: "consumeRace",
          name: "do-consume-race",
          state: "state-race",
          count: 8,
        }),
      );
      expect(race.body.results.filter((entry) => entry !== null)).toEqual([raceRecord]);
      expect(race.body.results.filter((entry) => entry === null)).toHaveLength(7);

      // 4. Invalid create input surfaces TypeError.
      const invalidCreate = yield* Effect.promise(() =>
        rpc<{ error: { name: string; message: string } }>(callerUrl, {
          op: "create",
          name: "do-typeerror",
          state: "",
          record: oauthRecord("do-typeerror"),
        }),
      );
      expect(invalidCreate.status).toBe(400);
      expect(invalidCreate.body.error.name).toBe("TypeError");

      // 5. Public selection DTO hides sealed ciphertext and duplicate appends fail atomically.
      const selectionId = "do-selection.nonce1234567890";
      const actor = { organizationId: "do-selection", userId: "user-do-selection" };
      const claimActor = { ...actor, brandProfileId: "profile-1" };
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "createSelection",
          name: "do-selection",
          selectionId,
          init: {
            expires_at: Date.now() + 600_000,
            organization_id: "do-selection",
            platform: "facebook",
            user_id: "user-do-selection",
          },
        }),
      );
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "appendSelectionCandidates",
          name: "do-selection",
          selectionId,
          candidates: [
            {
              account: {
                avatar_url: "https://example.com/avatar1.jpg",
                display_name: "Page One",
                id: "page-1",
                username: "pageone",
              },
              encryptedConnection: "meltiply:v2:primary:ciphertext1",
            },
          ],
        }),
      );
      const duplicateAppend = yield* Effect.promise(() =>
        rpc<{ error: { message: string } }>(callerUrl, {
          op: "appendSelectionCandidates",
          name: "do-selection",
          selectionId,
          candidates: [candidate("page-2", "secret-2"), candidate("page-1", "secret-overwrite")],
        }),
      );
      expect(duplicateAppend.status).toBe(400);
      expect(duplicateAppend.body.error.message).toContain("unique");

      yield* Effect.promise(() =>
        rpc(callerUrl, { op: "finalizeSelection", name: "do-selection", selectionId }),
      );
      const publicSelection = yield* Effect.promise(() =>
        rpc<{ result: { accounts: Array<{ id: string }> } | null }>(callerUrl, {
          op: "getSelection",
          name: "do-selection",
          selectionId,
          actor,
        }),
      );
      expect(publicSelection.body.result?.accounts.map((entry) => entry.id)).toEqual(["page-1"]);
      expect(JSON.stringify(publicSelection.body.result)).not.toContain("ciphertext1");

      // 6. Claim, release, re-claim, complete, and replay.
      const claim1 = yield* Effect.promise(() =>
        rpc<{ result: { status: string; claimToken?: string; encryptedConnection?: string } }>(
          callerUrl,
          {
            op: "claimSelection",
            name: "do-selection",
            selectionId,
            accountId: "page-1",
            actor: claimActor,
            idempotencyKey: "idem-1",
          },
        ),
      );
      expect(claim1.body.result.status).toBe("claimed");
      expect(claim1.body.result.encryptedConnection).toBe("meltiply:v2:primary:ciphertext1");
      const released = yield* Effect.promise(() =>
        rpc<{ result: boolean }>(callerUrl, {
          op: "releaseSelectionClaim",
          name: "do-selection",
          selectionId,
          claimToken: claim1.body.result.claimToken,
        }),
      );
      expect(released.body.result).toBe(true);

      const claim2 = yield* Effect.promise(() =>
        rpc<{ result: { status: string; claimToken?: string } }>(callerUrl, {
          op: "claimSelection",
          name: "do-selection",
          selectionId,
          accountId: "page-1",
          actor: claimActor,
          idempotencyKey: "idem-2",
        }),
      );
      expect(claim2.body.result.status).toBe("claimed");
      const completed = yield* Effect.promise(() =>
        rpc<{ result: boolean }>(callerUrl, {
          op: "completeSelection",
          name: "do-selection",
          selectionId,
          accountId: "page-1",
          claimToken: claim2.body.result.claimToken,
          idempotencyKey: "idem-2",
        }),
      );
      expect(completed.body.result).toBe(true);
      const replayed = yield* Effect.promise(() =>
        rpc<{ result: { status: string } }>(callerUrl, {
          op: "claimSelection",
          name: "do-selection",
          selectionId,
          accountId: "page-1",
          actor: claimActor,
          idempotencyKey: "idem-2",
        }),
      );
      expect(replayed.body.result).toEqual({ status: "replayed" });

      // 7. Paginated cancel across 140 candidates (> 128 batch size).
      const cancelSelectionId = "do-cancel.nonce1234567890";
      const cancelActor = { organizationId: "do-cancel", userId: "user-do-cancel" };
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "createSelection",
          name: "do-cancel",
          selectionId: cancelSelectionId,
          init: {
            expires_at: Date.now() + 600_000,
            organization_id: "do-cancel",
            platform: "facebook",
            user_id: "user-do-cancel",
          },
        }),
      );
      const batch = Array.from({ length: 140 }, (_, index) =>
        candidate(`acct-${String(index).padStart(4, "0")}`),
      );
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "appendSelectionCandidates",
          name: "do-cancel",
          selectionId: cancelSelectionId,
          candidates: batch,
        }),
      );
      yield* Effect.promise(() =>
        rpc(callerUrl, {
          op: "finalizeSelection",
          name: "do-cancel",
          selectionId: cancelSelectionId,
        }),
      );
      const cancelled = yield* Effect.promise(() =>
        rpc<{ result: { status: string } }>(callerUrl, {
          op: "cancelSelection",
          name: "do-cancel",
          selectionId: cancelSelectionId,
          actor: cancelActor,
        }),
      );
      expect(cancelled.body.result).toEqual({ status: "cancelled" });
    } finally {
      yield* destroy(stateHarnessStack, { stage: "dev_state_harness" });
    }
  }),
  { timeout: 60_000 },
);
