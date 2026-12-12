import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import type {
  AccountAnalyticsCandidate,
  AccountAnalyticsRepository,
  AccountAnalyticsSnapshotInsert,
} from "../src/repositories/account-analytics-repository";

export class FakeAccountAnalyticsStore {
  candidates: AccountAnalyticsCandidate[] = [];
  readonly snapshots: AccountAnalyticsSnapshotInsert[] = [];
  claimError: DatabaseError | null = null;
}

export function createFakeAccountAnalyticsRepository(
  store: FakeAccountAnalyticsStore,
): AccountAnalyticsRepository {
  return {
    claimCandidates: (_intervalHours, batchSize, platforms) =>
      store.claimError
        ? Effect.fail(store.claimError)
        : Effect.sync(() =>
            store.candidates
              .filter((row) => platforms.includes(row.platform))
              .slice(0, batchSize)
              .map((row) => structuredClone(row)),
          ),

    recordSnapshot: (snapshot) =>
      Effect.sync(() => {
        store.snapshots.push(snapshot);
      }),
  };
}
