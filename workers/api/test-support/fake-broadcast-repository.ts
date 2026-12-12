import { Effect } from "effect";

import { CoreApiError } from "../src/api-errors";
import type { IdempotencyRecord } from "../src/idempotency";
import type {
  BroadcastEndCompletion,
  BroadcastPublishedUpdate,
  BroadcastRepository,
  BroadcastRow,
} from "../src/repositories/broadcast-repository";

export class FakeBroadcastStore {
  readonly rows = new Map<string, BroadcastRow>();
  readonly idempotency = new Map<string, IdempotencyRecord>();
  readonly readUpdates: BroadcastPublishedUpdate[] = [];
  readonly endCompletions: BroadcastEndCompletion[] = [];
}

export function createFakeBroadcastRepository(store: FakeBroadcastStore): BroadcastRepository {
  return {
    loadAndReserve: (distributionId, endReservation) =>
      Effect.gen(function* () {
        const row = store.rows.get(distributionId) ?? null;
        if (!row) return { replay: null, row: null };
        if (!["admin", "editor"].includes(row.role) || !endReservation) {
          return { replay: null, row: structuredClone(row) };
        }
        const key = `${row.org_id}:${endReservation.operation}:${distributionId}`;
        const existing = store.idempotency.get(key);
        if (existing) {
          if (existing.request_hash !== endReservation.requestHash) {
            return yield* Effect.fail(
              new CoreApiError(
                409,
                "idempotency_conflict",
                "The Idempotency-Key was already used with a different request.",
              ),
            );
          }
          if (existing.response_status === null) {
            return yield* Effect.fail(
              new CoreApiError(
                409,
                "idempotency_in_progress",
                "A request with this Idempotency-Key is already in progress.",
              ),
            );
          }
          return { replay: structuredClone(existing), row: structuredClone(row) };
        }
        store.idempotency.set(key, {
          request_hash: endReservation.requestHash,
          response_body: null,
          response_status: null,
        });
        return { replay: null, row: structuredClone(row) };
      }),

    markPublishedFromRead: (update) =>
      Effect.sync(() => {
        store.readUpdates.push(update);
      }),

    completeEnd: (completion) =>
      Effect.sync(() => {
        store.endCompletions.push(completion);
        const key = `${completion.orgId}:${completion.operation}:${completion.distributionId}`;
        const existing = store.idempotency.get(key);
        store.idempotency.set(key, {
          request_hash: existing?.request_hash ?? "",
          response_body: { ended: true },
          response_status: 200,
        });
      }),
  };
}
