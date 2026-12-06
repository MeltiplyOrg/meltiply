import { Effect } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import { executeTypedQuery, typedSql } from "@meltiply/database/typed-sql";
import { sql } from "kysely";
import type { DatabaseError } from "@meltiply/domain";

export interface JobLeaseInput {
  aggregateId: string | null;
  aggregateType: string;
  eventKey: string;
  jobType: string;
  leaseSeconds: number;
  orgId: string | null;
}

export type JobLeaseClaim = "claimed" | "processing" | "settled";

const assetProcessingLeaseSeconds = 600;

const assetDeletionLeaseSeconds = 300;

export function assetLeaseSeconds(topic: string): number {
  return topic === "asset.deletion.requested"
    ? assetDeletionLeaseSeconds
    : assetProcessingLeaseSeconds;
}

export function claimJobLease(
  client: EffectTransactionClient,
  input: JobLeaseInput,
): Effect.Effect<JobLeaseClaim, DatabaseError> {
  const leaseExpiresAt = sql<Date>`now() + (${input.leaseSeconds} * interval '1 second')`;
  return executeTypedQuery(
    client,
    typedSql
      .insertInto("async_job_events")
      .values({
        aggregate_id: input.aggregateId,
        aggregate_type: input.aggregateType,
        event_key: input.eventKey,
        job_type: input.jobType,
        lease_expires_at: leaseExpiresAt,
        org_id: input.orgId,
      })
      .onConflict((conflict) =>
        conflict
          .column("event_key")
          .doUpdateSet({
            attempt_count: sql<number>`async_job_events.attempt_count + 1`,
            last_error: null,
            lease_expires_at: leaseExpiresAt,
            outcome: "processing",
            processed_at: null,
            updated_at: sql<Date>`now()`,
          })
          .where((eb) =>
            eb.or([
              eb("async_job_events.outcome", "=", "failed"),
              eb.and([
                eb("async_job_events.outcome", "=", "processing"),
                eb("async_job_events.lease_expires_at", "<=", eb.fn<Date>("now", [])),
              ]),
            ]),
          ),
      )
      .returning("event_key"),
  ).pipe(
    Effect.flatMap((claimed) => {
      if (claimed.length === 1) return Effect.succeed("claimed" as const);
      return executeTypedQuery(
        client,
        typedSql
          .selectFrom("async_job_events")
          .select("outcome")
          .where("event_key", "=", input.eventKey),
      ).pipe(
        Effect.map((existing) =>
          existing[0]?.outcome === "processing" ? ("processing" as const) : ("settled" as const),
        ),
      );
    }),
  );
}

export function finishJobLease(
  client: EffectTransactionClient,
  eventKey: string,
  outcome: "failed" | "skipped" | "succeeded",
  options: { aggregateId?: string | null; error?: string } = {},
): Effect.Effect<void, DatabaseError> {
  return executeTypedQuery(
    client,
    typedSql
      .updateTable("async_job_events")
      .set((eb) => ({
        aggregate_id: eb.fn("coalesce", [
          eb.val(options.aggregateId ?? null),
          eb.ref("aggregate_id"),
        ]),
        last_error: options.error ?? null,
        lease_expires_at: null,
        outcome,
        processed_at: outcome === "failed" ? null : sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      }))
      .where("event_key", "=", eventKey),
  ).pipe(Effect.asVoid);
}
