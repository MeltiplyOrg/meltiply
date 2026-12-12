import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import type {
  ClaimedRetentionObject,
  RetentionRepository,
} from "../src/repositories/retention-repository";

export class FakeRetentionStore {
  readonly counts = new Map<string, number>();
  readonly failures = new Map<string, DatabaseError>();
  dueBrandProfileIds: string[] = [];
  claimedObjects: ClaimedRetentionObject[] = [];
  readonly settledObjectIds: string[] = [];
  readonly deletedProfileBatches: string[][] = [];
  readonly invokedSteps: string[] = [];
}

export function createFakeRetentionRepository(store: FakeRetentionStore): RetentionRepository {
  const step = (name: string) => {
    store.invokedSteps.push(name);
    const failure = store.failures.get(name);
    if (failure) return Effect.fail(failure);
    return Effect.succeed(store.counts.get(name) ?? 0);
  };

  return {
    deleteExpiredIdempotencyKeys: () => step("idempotency_keys"),
    deleteProcessedWebhookEvents: () => step("webhook_events"),
    deleteTerminalOutboxEvents: () => step("outbox_events"),
    deleteCompletedAsyncJobEvents: () => step("async_job_events"),
    deleteOldUsageCorrections: () => step("usage_corrections"),
    deleteOldAnalyticsSnapshots: () => step("analytics_snapshots"),
    deleteStaleUsageBuckets: () => step("reporting_publication_daily"),
    findDueBrandProfiles: () => {
      store.invokedSteps.push("brand_profiles");
      const failure = store.failures.get("brand_profiles");
      if (failure) return Effect.fail(failure);
      return Effect.succeed([...store.dueBrandProfileIds]);
    },
    claimBrandProfileObjects: () => Effect.succeed([...store.claimedObjects]),
    settleDeletedObjects: (objects) =>
      Effect.sync(() => {
        for (const item of objects) store.settledObjectIds.push(item.id);
      }),
    deletePurgedBrandProfiles: (profileIds) =>
      Effect.sync(() => {
        store.deletedProfileBatches.push([...profileIds]);
        return profileIds.length;
      }),
  };
}
