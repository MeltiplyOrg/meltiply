import type {
  OAuthSelectionAccount,
  OAuthSelectionCandidate,
  OAuthStateRecord,
} from "@meltiply/contracts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createOAuthStateCoordinatorShape,
  stateWorkerNotFoundBody,
  type OAuthStateEffectStorage,
} from "../src/oauth-state-runtime";
import type { OAuthSelectionRecord } from "../src/index";

type StoredEntry =
  | OAuthStateRecord
  | OAuthSelectionRecord
  | OAuthSelectionAccount
  | { encrypted_connection: string };

type StoredEntriesMap = Record<string, StoredEntry>;

class InMemoryDurableObjectStorage {
  private entries = new Map<string, StoredEntry>();
  private alarmAt: number | null = null;
  private deleteCalls = 0;
  public failOnDeleteCall: number | undefined;

  async get<T>(key: string): Promise<T | undefined> {
    const value = this.entries.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }

  async put(keyOrEntries: string | StoredEntriesMap, value?: StoredEntry): Promise<void> {
    if (value !== undefined && Object.prototype.toString.call(keyOrEntries) === "[object String]") {
      this.entries.set(String(keyOrEntries), structuredClone(value));
      return;
    }
    for (const [key, entry] of Object.entries(keyOrEntries as StoredEntriesMap)) {
      this.entries.set(key, structuredClone(entry));
    }
  }

  async delete(keyOrKeys: string | string[]): Promise<boolean | number> {
    this.deleteCalls += 1;
    if (this.failOnDeleteCall !== undefined && this.deleteCalls === this.failOnDeleteCall) {
      throw new Error("Interrupted candidate cleanup");
    }
    if (!Array.isArray(keyOrKeys)) {
      return this.entries.delete(keyOrKeys);
    }
    let deleted = 0;
    for (const key of keyOrKeys) {
      if (this.entries.delete(key)) deleted += 1;
    }
    return deleted;
  }

  async list<T>(options?: {
    prefix?: string;
    limit?: number;
    startAfter?: string;
  }): Promise<Map<string, T>> {
    const keys = [...this.entries.keys()].sort();
    const result = new Map<string, T>();
    const prefix = options?.prefix ?? "";
    const startAfter = options?.startAfter;
    const limit = options?.limit ?? Number.POSITIVE_INFINITY;
    for (const key of keys) {
      if (prefix && !key.startsWith(prefix)) continue;
      if (startAfter !== undefined && key <= startAfter) continue;
      result.set(key, structuredClone(this.entries.get(key)) as T);
      if (result.size >= limit) break;
    }
    return result;
  }

  async getAlarm(): Promise<number | null> {
    return this.alarmAt;
  }

  async setAlarm(scheduledTime: number | Date): Promise<void> {
    this.alarmAt = scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime;
  }

  async transaction<T>(closure: () => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.entries);
    const alarmSnapshot = this.alarmAt;
    try {
      return await closure();
    } catch (error) {
      this.entries = snapshot;
      this.alarmAt = alarmSnapshot;
      throw error;
    }
  }
}

function makeCoordinator() {
  const storage = new InMemoryDurableObjectStorage();
  const effectStorage: OAuthStateEffectStorage = {
    deleteMany: (keys) =>
      Effect.promise(async () => {
        await storage.delete([...keys]);
      }),
    deleteOne: (key) =>
      Effect.promise(async () => {
        await storage.delete(key);
      }),
    get: (key) => Effect.promise(() => storage.get(key)),
    getAlarm: Effect.promise(() => storage.getAlarm()),
    list: (options) => Effect.promise(() => storage.list(options)),
    putMany: (entries) => Effect.promise(() => storage.put(entries)),
    putOne: (key, value) => Effect.promise(() => storage.put(key, value)),
    setAlarm: (scheduledTime) => Effect.promise(() => storage.setAlarm(scheduledTime)),
    transaction: (body) =>
      Effect.orDie(Effect.promise(() => storage.transaction(() => Effect.runPromise(body)))),
  };
  const shape = createOAuthStateCoordinatorShape(effectStorage);
  const run = <T>(effect: Effect.Effect<T, never, never>) => Effect.runPromise(effect);
  const instance = {
    alarm: () => run(shape.alarm()),
    appendSelectionCandidates: (
      selectionId: string,
      candidates: ReadonlyArray<OAuthSelectionCandidate>,
    ) => run(shape.appendSelectionCandidates(selectionId, candidates)),
    cancelSelection: (selectionId: string, actor: { organizationId: string; userId: string }) =>
      run(shape.cancelSelection(selectionId, actor)),
    claimSelection: (
      selectionId: string,
      accountId: string,
      actor: { brandProfileId: string; organizationId: string; userId: string },
      idempotencyKey: string,
      leaseMs?: number,
    ) => run(shape.claimSelection(selectionId, accountId, actor, idempotencyKey, leaseMs)),
    completeSelection: (
      selectionId: string,
      accountId: string,
      claimToken: string,
      idempotencyKey: string,
    ) => run(shape.completeSelection(selectionId, accountId, claimToken, idempotencyKey)),
    consume: (state: string) => run(shape.consume(state)),
    create: (state: string, record: OAuthStateRecord) => run(shape.create(state, record)),
    createSelection: (
      selectionId: string,
      init: {
        expires_at: number;
        organization_id: string;
        platform: "facebook" | "instagram" | "threads" | "tiktok" | "youtube";
        user_id: string;
      },
    ) => run(shape.createSelection(selectionId, init)),
    finalizeSelection: (selectionId: string) => run(shape.finalizeSelection(selectionId)),
    getSelection: (selectionId: string, actor: { organizationId: string; userId: string }) =>
      run(shape.getSelection(selectionId, actor)),
    releaseSelectionClaim: (selectionId: string, claimToken: string) =>
      run(shape.releaseSelectionClaim(selectionId, claimToken)),
  };
  return { instance, storage };
}

type CoordinatorInstance = ReturnType<typeof makeCoordinator>["instance"];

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

async function seedFinalizedSelection(
  instance: CoordinatorInstance,
  org: string,
  candidates: ReadonlyArray<OAuthSelectionCandidate>,
  expiresAt = Date.now() + 600_000,
) {
  const selectionId = `${org}.nonce1234567890`;
  await instance.createSelection(selectionId, {
    expires_at: expiresAt,
    organization_id: org,
    platform: "facebook",
    user_id: `user-${org}`,
  });
  await instance.appendSelectionCandidates(selectionId, candidates);
  await instance.finalizeSelection(selectionId);
  return {
    actor: { organizationId: org, userId: `user-${org}` },
    claimActor: { brandProfileId: "profile-1", organizationId: org, userId: `user-${org}` },
    selectionId,
  };
}

describe("OAuthStateCoordinator storage and alarm invariants", () => {
  it("executes consume inside storage.transaction", async () => {
    const { instance, storage } = makeCoordinator();
    const record = oauthRecord("do-consume-tx");
    await instance.create("state-tx", record);

    const txSpy = vi.spyOn(storage, "transaction");
    expect(await instance.consume("state-tx")).toEqual(record);
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(await instance.consume("state-tx")).toBeNull();
  });

  it("rejects duplicate candidate appends without writing partial storage keys", async () => {
    const { instance, storage } = makeCoordinator();
    const selectionId = "do-append-atomic.nonce1234567890";
    await instance.createSelection(selectionId, {
      expires_at: Date.now() + 600_000,
      organization_id: "do-append-atomic",
      platform: "facebook",
      user_id: "user-1",
    });
    await instance.appendSelectionCandidates(selectionId, [candidate("page-1", "secret-1")]);

    await expect(
      instance.appendSelectionCandidates(selectionId, [
        candidate("page-2", "secret-2"),
        candidate("page-1", "secret-overwrite"),
      ]),
    ).rejects.toThrow("unique");

    const stored = await storage.get<OAuthSelectionRecord>(`selection:${selectionId}`);
    expect(stored?.account_ids).toEqual(["page-1"]);
    expect(await storage.get(`selection-credential:${selectionId}:page-1`)).toEqual({
      encrypted_connection: "secret-1",
    });
    expect(await storage.get(`selection-account:${selectionId}:page-2`)).toBeUndefined();
  });

  it("rolls back candidate cleanup when storage.delete fails mid-completion", async () => {
    const { instance, storage } = makeCoordinator();
    const batch = Array.from({ length: 65 }, (_, index) => candidate(`page-${index}`));
    const { actor, claimActor, selectionId } = await seedFinalizedSelection(
      instance,
      "do-rollback-delete",
      batch,
    );
    const claim = await instance.claimSelection(selectionId, "page-7", claimActor, "idem-rb");
    if (claim.status !== "claimed") throw new Error("Expected claimed");

    storage.failOnDeleteCall = 2;
    try {
      await expect(
        instance.completeSelection(selectionId, "page-7", claim.claimToken, "idem-rb"),
      ).rejects.toMatchObject({ _tag: "OAuthStateStorageError" });
    } finally {
      storage.failOnDeleteCall = undefined;
    }

    const recovered = await instance.getSelection(selectionId, actor);
    expect(recovered?.accounts).toHaveLength(65);
  });

  it("paginates candidate deletion via startAfter across storage list pages", async () => {
    const { instance, storage } = makeCoordinator();
    const batch = Array.from({ length: 140 }, (_, index) =>
      candidate(`acct-${String(index).padStart(4, "0")}`),
    );
    const { actor, selectionId } = await seedFinalizedSelection(
      instance,
      "do-paginated-cancel",
      batch,
    );

    const listSpy = vi.spyOn(storage, "list");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await instance.cancelSelection(selectionId, actor)).toEqual({ status: "cancelled" });
    }
    const cleanupCalls = listSpy.mock.calls
      .map(([options]) => options)
      .filter((options) => options?.prefix === `selection-account:${selectionId}:`);
    expect(cleanupCalls).toEqual([
      { limit: 128, prefix: `selection-account:${selectionId}:` },
      {
        limit: 128,
        prefix: `selection-account:${selectionId}:`,
        startAfter: `selection-account:${selectionId}:acct-0127`,
      },
    ]);
    expect((await storage.list({ prefix: `selection-account:${selectionId}:` })).size).toBe(0);
    expect((await storage.list({ prefix: `selection-credential:${selectionId}:` })).size).toBe(0);
  });

  it("alarm sweeps expired state, strips claimed selection evidence, and reschedules", async () => {
    const { instance, storage } = makeCoordinator();
    const now = Date.now();
    const liveExpiry = now + 60_000;
    const live = oauthRecord("do-alarm-sweep", liveExpiry);
    await instance.create("state-live", live);

    await storage.put({
      "oauth:state-old": oauthRecord("do-alarm-sweep", now - 10),
      "selection:sel-expired": {
        account_ids: ["p1"],
        expires_at: now - 10,
        id: "sel-expired",
        organization_id: "do-alarm-sweep",
        platform: "facebook",
        ready: false,
        status: "pending",
        user_id: "u1",
      } satisfies OAuthSelectionRecord,
      "selection-account:sel-expired:p1": candidate("p1").account,
      "selection-credential:sel-expired:p1": { encrypted_connection: "orphan" },
      "selection:sel-claimed": {
        account_ids: ["p2"],
        claim: {
          brand_profile_id: "profile-1",
          expires_at: now + 25_000,
          idempotency_key: "idem-1",
          token: "tok-1",
        },
        expires_at: now - 50,
        id: "sel-claimed",
        organization_id: "do-alarm-sweep",
        pinned_account_id: "p2",
        platform: "facebook",
        ready: true,
        status: "pending",
        user_id: "u1",
      } satisfies OAuthSelectionRecord,
      "selection-account:sel-claimed:p2": candidate("p2").account,
      "selection-credential:sel-claimed:p2": { encrypted_connection: "claimed-secret" },
    });

    await instance.alarm();

    expect(await storage.getAlarm()).toBe(liveExpiry);
    expect(await storage.get("oauth:state-old")).toBeUndefined();
    expect(await storage.get("selection:sel-expired")).toBeUndefined();
    expect(await storage.get("selection-credential:sel-expired:p1")).toBeUndefined();
    expect(await storage.get("selection-credential:sel-claimed:p2")).toBeUndefined();
    const stripped = await storage.get<OAuthSelectionRecord>("selection:sel-claimed");
    expect(stripped?.account_ids).toEqual([]);
    expect(stripped?.claim?.token).toBe("tok-1");
    expect(await instance.consume("state-live")).toEqual(live);
  });

  it("builds the exact 404 JSON error body", () => {
    expect(stateWorkerNotFoundBody()).toEqual({
      error: {
        code: "not_found",
        details: [],
        message: "The State Worker has no public HTTP routes.",
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        retryable: false,
      },
    });
  });
});
