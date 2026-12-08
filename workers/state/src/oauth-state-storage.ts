import type { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Cause, Effect } from "effect";
import type { OAuthSelectionAccount } from "@meltiply/contracts";

import {
  OAuthStateStorageError,
  type InvalidOAuthStateError,
  STORAGE_DELETE_BATCH,
} from "./oauth-state-rules";
import type { OAuthStateStorageEntry } from "./oauth-state-storage-entry";

type CloudflareStateStorage = DurableObjectState["Service"]["storage"];

export interface OAuthStateEffectStorage<R = never> {
  get<T extends OAuthStateStorageEntry>(key: string): Effect.Effect<T | undefined, never, R>;
  list<T extends OAuthStateStorageEntry>(options?: {
    prefix?: string;
    limit?: number;
    startAfter?: string;
  }): Effect.Effect<Map<string, T>, never, R>;
  putOne<T extends OAuthStateStorageEntry>(key: string, value: T): Effect.Effect<void, never, R>;
  putMany<T extends OAuthStateStorageEntry>(
    entries: Record<string, T>,
  ): Effect.Effect<void, never, R>;
  deleteOne(key: string): Effect.Effect<void, never, R>;
  deleteMany(keys: ReadonlyArray<string>): Effect.Effect<void, never, R>;
  readonly getAlarm: Effect.Effect<number | null, never, R>;
  setAlarm(scheduledTime: number): Effect.Effect<void, never, R>;
  transaction<A>(effect: Effect.Effect<A, never, R>): Effect.Effect<A, never, R>;
}

export function storageEffect<A, R>(
  message: string,
  effect: Effect.Effect<A, never, R>,
): Effect.Effect<A, OAuthStateStorageError, R> {
  return Effect.catchCause(effect, (cause) => {
    const squashed = Cause.squash(cause);
    return Effect.fail(
      new OAuthStateStorageError({
        cause: squashed instanceof Error ? squashed.name : undefined,
        message,
      }),
    );
  });
}

export function wireBoundary<A, R>(
  effect: Effect.Effect<A, InvalidOAuthStateError | OAuthStateStorageError, R>,
): Effect.Effect<A, never, R> {
  return Effect.orDie(
    effect.pipe(
      Effect.catchTag("InvalidOAuthStateError", (error) =>
        Effect.die(new TypeError(error.message)),
      ),
    ),
  );
}

export function deleteStorageKeysEffect<R>(
  storage: OAuthStateEffectStorage<R>,
  keys: ReadonlyArray<string>,
  message: string,
) {
  return Effect.gen(function* () {
    for (let i = 0; i < keys.length; i += STORAGE_DELETE_BATCH) {
      yield* storageEffect(message, storage.deleteMany(keys.slice(i, i + STORAGE_DELETE_BATCH)));
    }
  });
}

export function putStorageEntriesEffect<R>(
  storage: OAuthStateEffectStorage<R>,
  entries: Record<string, OAuthStateStorageEntry>,
  message: string,
) {
  return Effect.gen(function* () {
    const pairs = Object.entries(entries);
    for (let i = 0; i < pairs.length; i += STORAGE_DELETE_BATCH) {
      yield* storageEffect(
        message,
        storage.putMany(Object.fromEntries(pairs.slice(i, i + STORAGE_DELETE_BATCH))),
      );
    }
  });
}

export function armExpiryAlarmEffect<R>(storage: OAuthStateEffectStorage<R>, expiresAt: number) {
  return Effect.gen(function* () {
    const currentAlarm = yield* storageEffect(
      "Failed to read the OAuth state alarm.",
      storage.getAlarm,
    );
    if (currentAlarm === null || expiresAt < currentAlarm) {
      yield* storageEffect("Failed to arm the OAuth state alarm.", storage.setAlarm(expiresAt));
    }
  });
}

export function deleteSelectionCandidatesEffect<R>(
  storage: OAuthStateEffectStorage<R>,
  selectionId: string,
) {
  return Effect.gen(function* () {
    const prefix = `selection-account:${selectionId}:`;
    let startAfter: string | undefined;
    for (;;) {
      const page = yield* storageEffect(
        "Failed to list candidate entries for cleanup.",
        storage.list<OAuthSelectionAccount>({
          limit: STORAGE_DELETE_BATCH,
          prefix,
          ...(startAfter !== undefined ? { startAfter } : {}),
        }),
      );
      if (page.size === 0) break;
      const keys: string[] = [];
      let lastKey: string | undefined;
      for (const metadataKey of page.keys()) {
        lastKey = metadataKey;
        keys.push(metadataKey);
        keys.push(`selection-credential:${metadataKey.slice("selection-account:".length)}`);
      }
      yield* deleteStorageKeysEffect(storage, keys, "Failed to delete candidate entries.");
      if (page.size < STORAGE_DELETE_BATCH || lastKey === undefined) break;
      startAfter = lastKey;
    }
  });
}

export function stateWorkerNotFoundBody() {
  return {
    error: {
      code: "not_found",
      details: [],
      message: "The State Worker has no public HTTP routes.",
      request_id: crypto.randomUUID(),
      retryable: false,
    },
  } as const;
}

export const transact = <A, R>(
  storage: OAuthStateEffectStorage<R>,
  program: Effect.Effect<A, InvalidOAuthStateError | OAuthStateStorageError, R>,
) => storage.transaction(wireBoundary(program));

export function cloudflareOAuthStateStorage(
  storage: CloudflareStateStorage,
): OAuthStateEffectStorage<RuntimeContext> {
  return {
    deleteMany: (keys) => storage.delete([...keys]).pipe(Effect.asVoid),
    deleteOne: (key) => storage.delete(key).pipe(Effect.asVoid),
    get: (key) => storage.get(key),
    getAlarm: storage.getAlarm(),
    list: (options) => storage.list(options),
    putMany: (entries) => storage.put(entries),
    putOne: (key, value) => storage.put(key, value),
    setAlarm: (scheduledTime) => storage.setAlarm(scheduledTime),
    transaction: (effect) => Effect.orDie(storage.transaction(effect)),
  };
}
