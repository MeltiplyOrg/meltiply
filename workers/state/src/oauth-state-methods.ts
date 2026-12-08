import { Effect } from "effect";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type {
  CancelSelectionResult,
  ClaimSelectionResult,
  OAuthSelectionAccount,
  OAuthSelectionCandidate,
  OAuthSelectionInit,
  OAuthSelectionPublic,
  OAuthStateRecord,
} from "@meltiply/contracts";

import {
  decideSelectionCancel,
  decideSelectionClaim,
  decideSelectionCompletion,
  decideSelectionRelease,
  InvalidOAuthStateError,
  planAlarmSweep,
  planCandidateAppend,
  projectPublicSelection,
  validateOAuthSelectionCreateEffect,
  validateOAuthStateCreateEffect,
  type OAuthSelectionRecord,
} from "./oauth-state-rules";
import {
  armExpiryAlarmEffect,
  deleteSelectionCandidatesEffect,
  deleteStorageKeysEffect,
  putStorageEntriesEffect,
  storageEffect,
  transact,
  wireBoundary,
  type OAuthStateEffectStorage,
} from "./oauth-state-storage";

type SelectionActor = { organizationId: string; userId: string };
type ClaimActor = { brandProfileId: string; organizationId: string; userId: string };

export interface OAuthStateCoordinatorShape<R = RuntimeContext> {
  create(state: string, record: OAuthStateRecord): Effect.Effect<void, never, R>;
  consume(state: string): Effect.Effect<OAuthStateRecord | null, never, R>;
  createSelection(selectionId: string, init: OAuthSelectionInit): Effect.Effect<void, never, R>;
  appendSelectionCandidates(
    selectionId: string,
    candidates: ReadonlyArray<OAuthSelectionCandidate>,
  ): Effect.Effect<void, never, R>;
  finalizeSelection(selectionId: string): Effect.Effect<void, never, R>;
  getSelection(
    selectionId: string,
    actor: SelectionActor,
  ): Effect.Effect<OAuthSelectionPublic | null, never, R>;
  claimSelection(
    selectionId: string,
    accountId: string,
    actor: ClaimActor,
    idempotencyKey: string,
    leaseMs?: number,
  ): Effect.Effect<ClaimSelectionResult, never, R>;
  completeSelection(
    selectionId: string,
    accountId: string,
    claimToken: string,
    idempotencyKey: string,
  ): Effect.Effect<boolean, never, R>;
  releaseSelectionClaim(selectionId: string, claimToken: string): Effect.Effect<boolean, never, R>;
  cancelSelection(
    selectionId: string,
    actor: SelectionActor,
  ): Effect.Effect<CancelSelectionResult, never, R>;
  alarm(): Effect.Effect<void, never, R>;
}

function createMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (state: string, record: OAuthStateRecord) => {
    const program = Effect.gen(function* () {
      yield* validateOAuthStateCreateEffect(state, record);
      yield* storageEffect(
        "Failed to persist OAuth state.",
        storage.putOne(`oauth:${state}`, record),
      );
      yield* armExpiryAlarmEffect(storage, record.expires_at);
    });
    return transact(storage, program);
  };
}

function consumeMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (state: string) => {
    const key = `oauth:${state}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth state.",
        storage.get<OAuthStateRecord>(key),
      );
      if (!record) return null;
      yield* storageEffect("Failed to delete OAuth state.", storage.deleteOne(key));
      return record.expires_at > Date.now() ? record : null;
    });
    return transact(storage, program);
  };
}

function createSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, init: OAuthSelectionInit) => {
    const program = Effect.gen(function* () {
      yield* validateOAuthSelectionCreateEffect(selectionId, init);
      const record: OAuthSelectionRecord = {
        account_ids: [],
        expires_at: init.expires_at,
        id: selectionId,
        organization_id: init.organization_id,
        platform: init.platform,
        ready: false,
        status: "pending",
        user_id: init.user_id,
      };
      yield* storageEffect(
        "Failed to persist OAuth selection.",
        storage.putOne(`selection:${selectionId}`, record),
      );
      yield* armExpiryAlarmEffect(storage, record.expires_at);
    });
    return transact(storage, program);
  };
}

function appendSelectionCandidatesMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, candidates: ReadonlyArray<OAuthSelectionCandidate>) => {
    const program = Effect.gen(function* () {
      const key = `selection:${selectionId}`;
      const record = yield* storageEffect(
        "Failed to read OAuth selection for appending candidates.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const { entries, updated } = yield* planCandidateAppend(selectionId, record, candidates);
      yield* putStorageEntriesEffect(
        storage,
        entries,
        "Failed to persist candidate OAuth connections.",
      );
      yield* storageEffect(
        "Failed to update OAuth selection account IDs.",
        storage.putOne(key, updated),
      );
    });
    return transact(storage, program);
  };
}

function finalizeSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string) => {
    const program = Effect.gen(function* () {
      const key = `selection:${selectionId}`;
      const record = yield* storageEffect(
        "Failed to read OAuth selection for finalization.",
        storage.get<OAuthSelectionRecord>(key),
      );
      if (!record || record.status !== "pending") {
        return yield* Effect.fail(
          new InvalidOAuthStateError({ message: "Selection does not exist or is not pending." }),
        );
      }
      const updated: OAuthSelectionRecord = { ...record, ready: true };
      yield* storageEffect("Failed to finalize OAuth selection.", storage.putOne(key, updated));
      yield* armExpiryAlarmEffect(storage, record.expires_at);
    });
    return transact(storage, program);
  };
}

function getSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, actor: SelectionActor) => {
    const key = `selection:${selectionId}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth selection.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const now = Date.now();
      if (projectPublicSelection(record, actor, [], now) === null) return null;
      const metadataEntries = yield* storageEffect(
        "Failed to list candidate accounts for selection.",
        storage.list<OAuthSelectionAccount>({ prefix: `selection-account:${selectionId}:` }),
      );
      return projectPublicSelection(record, actor, metadataEntries.values(), now);
    });
    return wireBoundary(program);
  };
}

function claimSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (
    selectionId: string,
    accountId: string,
    actor: ClaimActor,
    idempotencyKey: string,
    leaseMs: number = 30_000,
  ) => {
    const key = `selection:${selectionId}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth selection for claim.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const now = Date.now();
      const decision = decideSelectionClaim(record, accountId, actor, idempotencyKey, now);
      if (decision.kind === "result") return decision.result;
      const candidateEntry = yield* storageEffect(
        "Failed to read candidate OAuth connection.",
        storage.get<{ encrypted_connection: string }>(
          `selection-credential:${selectionId}:${accountId}`,
        ),
      );
      if (!candidateEntry?.encrypted_connection) {
        return {
          message: "The selected account was not found in this authorization.",
          status: "invalid_account",
        } as const;
      }
      const claimToken = crypto.randomUUID();
      const updated: OAuthSelectionRecord = {
        ...decision.record,
        claim: {
          brand_profile_id: actor.brandProfileId,
          expires_at: now + leaseMs,
          idempotency_key: idempotencyKey,
          token: claimToken,
        },
        pinned_account_id: accountId,
      };
      yield* storageEffect("Failed to update OAuth selection claim.", storage.putOne(key, updated));
      return {
        claimToken,
        encryptedConnection: candidateEntry.encrypted_connection,
        organizationId: decision.record.organization_id,
        platform: decision.record.platform,
        status: "claimed",
        userId: decision.record.user_id,
      } as const;
    });
    return transact(storage, program);
  };
}

function completeSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, accountId: string, claimToken: string, idempotencyKey: string) => {
    const key = `selection:${selectionId}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth selection for completion.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const updated = decideSelectionCompletion(
        record,
        accountId,
        claimToken,
        idempotencyKey,
        Date.now(),
      );
      if (!updated) return false;
      yield* deleteSelectionCandidatesEffect(storage, selectionId);
      yield* storageEffect(
        "Failed to save completed OAuth selection.",
        storage.putOne(key, updated),
      );
      return true;
    });
    return transact(storage, program);
  };
}

function releaseSelectionClaimMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, claimToken: string) => {
    const key = `selection:${selectionId}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth selection for release.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const updated = decideSelectionRelease(record, claimToken);
      if (!updated) return false;
      yield* storageEffect(
        "Failed to release OAuth selection claim.",
        storage.putOne(key, updated),
      );
      return true;
    });
    return transact(storage, program);
  };
}

function cancelSelectionMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return (selectionId: string, actor: SelectionActor) => {
    const key = `selection:${selectionId}`;
    const program = Effect.gen(function* () {
      const record = yield* storageEffect(
        "Failed to read OAuth selection for cancellation.",
        storage.get<OAuthSelectionRecord>(key),
      );
      const decision = decideSelectionCancel(record, actor, Date.now());
      if (decision.kind === "return") return decision.result;
      yield* deleteSelectionCandidatesEffect(storage, selectionId);
      yield* storageEffect(
        "Failed to cancel OAuth selection.",
        storage.putOne(key, decision.updated),
      );
      return { status: "cancelled" } as const;
    });
    return transact(storage, program);
  };
}

function alarmMethod<R>(storage: OAuthStateEffectStorage<R>) {
  return () => {
    const program = Effect.gen(function* () {
      const oauthEntries = yield* storageEffect(
        "Failed to list OAuth state entries.",
        storage.list<OAuthStateRecord>({ prefix: "oauth:" }),
      );
      const selectionEntries = yield* storageEffect(
        "Failed to list OAuth selection entries.",
        storage.list<OAuthSelectionRecord>({ prefix: "selection:" }),
      );
      const plan = planAlarmSweep(oauthEntries, selectionEntries, Date.now());
      for (const selectionId of plan.cleanupSelectionIds) {
        yield* deleteSelectionCandidatesEffect(storage, selectionId);
      }
      yield* deleteStorageKeysEffect(
        storage,
        plan.expiredKeys,
        "Failed to delete expired OAuth entries.",
      );
      yield* putStorageEntriesEffect(
        storage,
        plan.strippedMasters,
        "Failed to strip expired OAuth selections.",
      );
      if (plan.nextAlarm !== undefined) {
        yield* storageEffect(
          "Failed to reschedule the OAuth state alarm.",
          storage.setAlarm(plan.nextAlarm),
        );
      }
    });
    return transact(storage, program);
  };
}

export function createOAuthStateCoordinatorShape<R>(
  storage: OAuthStateEffectStorage<R>,
): OAuthStateCoordinatorShape<R> {
  return {
    alarm: alarmMethod(storage),
    appendSelectionCandidates: appendSelectionCandidatesMethod(storage),
    cancelSelection: cancelSelectionMethod(storage),
    claimSelection: claimSelectionMethod(storage),
    completeSelection: completeSelectionMethod(storage),
    consume: consumeMethod(storage),
    create: createMethod(storage),
    createSelection: createSelectionMethod(storage),
    finalizeSelection: finalizeSelectionMethod(storage),
    getSelection: getSelectionMethod(storage),
    releaseSelectionClaim: releaseSelectionClaimMethod(storage),
  };
}
