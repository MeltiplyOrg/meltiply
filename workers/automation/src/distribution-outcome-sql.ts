import { typedSql, type TableRow } from "@meltiply/database/typed-sql";
import { sql, type RawBuilder } from "kysely";

import { sqlNow, sqlSecondsFromNow } from "./distribution-sql";

export interface DistributionOutcomeWriteRow {
  readonly analytics_event_id: TableRow<"distributions">["analytics_sync_event_id"];
  readonly comments_event_id: TableRow<"distributions">["comments_sync_event_id"];
  readonly reconciliation_attempt_count: TableRow<"distributions">["reconciliation_attempt_count"];
  readonly status: TableRow<"distributions">["status"];
}

const outcomeReturning = [
  sql<string | null>`analytics_sync_event_id::text`.as("analytics_event_id"),
  sql<string | null>`comments_sync_event_id::text`.as("comments_event_id"),
  "reconciliation_attempt_count",
  "status",
] as const;

function publicationSyncAssignments(outcomeStatus: string, commentsEnabled: boolean) {
  return {
    analytics_next_sync_at: sql<Date | null>`case when ${outcomeStatus} = 'published' then coalesce(analytics_next_sync_at, now()) else analytics_next_sync_at end`,
    analytics_sync_event_id: sql<
      string | null
    >`case when ${outcomeStatus} = 'published' then coalesce(analytics_sync_event_id, gen_random_uuid()) else analytics_sync_event_id end`,
    comments_next_sync_at: sql<Date | null>`case when ${outcomeStatus} = 'published' and ${commentsEnabled} then coalesce(comments_next_sync_at, now()) else comments_next_sync_at end`,
    comments_sync_event_id: sql<
      string | null
    >`case when ${outcomeStatus} = 'published' and ${commentsEnabled} then coalesce(comments_sync_event_id, gen_random_uuid()) else comments_sync_event_id end`,
  } as const;
}

function sharedOutcomeAssignments(input: {
  readonly outcomeStatus:
    | "awaiting_provider"
    | "delivered"
    | "failed"
    | "needs_reconciliation"
    | "published";
  readonly providerOperationId: string | null;
  readonly warningsJson: string | null;
}) {
  return {
    provider_operation_id: sql<
      string | null
    >`coalesce(${input.providerOperationId}, provider_operation_id)`,
    provider_warnings: sql<
      TableRow<"distributions">["provider_warnings"]
    >`coalesce(${input.warningsJson}::jsonb, provider_warnings)`,
    published_at: sql<Date | null>`case when ${input.outcomeStatus} = 'published' then coalesce(published_at, now()) else published_at end`,
  } as const;
}

function failureAssignments(
  input: {
    readonly errorCode: string | null;
    readonly errorMessage: string | null;
    readonly failureRetryable: boolean | null;
  },
  overwriteCondition: RawBuilder<unknown>,
) {
  return {
    error_message: sql<
      string | null
    >`case when ${overwriteCondition} then ${input.errorMessage} else error_message end`,
    failure_code: sql<
      string | null
    >`case when ${overwriteCondition} then ${input.errorCode} else failure_code end`,
    failure_retryable: sql<
      boolean | null
    >`case when ${overwriteCondition} then ${input.failureRetryable} else failure_retryable end`,
  } as const;
}

type PublicationOutcomeStatus =
  | "awaiting_provider"
  | "delivered"
  | "failed"
  | "needs_reconciliation"
  | "published";

interface PublicationOutcomeInput {
  readonly commentsEnabled: boolean;
  readonly distributionId: string;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly failureRetryable: boolean | null;
  readonly outcomeStatus: PublicationOutcomeStatus;
  readonly providerOperationId: string | null;
  readonly warningsJson: string | null;
}

interface PublicationOutcomeWriteInput extends PublicationOutcomeInput {
  readonly nextAttemptDelay: number | null;
  readonly providerPostId: string | null;
  readonly providerUrl: string | null;
}

interface OutcomeDeltaAssignments {
  readonly next_attempt_at: RawBuilder<Date | null>;
  readonly platform_post_id: RawBuilder<string | null>;
  readonly platform_url: RawBuilder<string | null>;
  readonly provider_poll_attempts: RawBuilder<number>;
  readonly reconciliation_attempt_count?: RawBuilder<number>;
  readonly status: RawBuilder<string>;
}

function providerEvidenceAssignments(
  overwriteCondition: RawBuilder<unknown>,
  providerPostId: string | null,
  providerUrl: string | null,
) {
  return {
    platform_post_id: sql<
      string | null
    >`case when ${overwriteCondition} then coalesce(${providerPostId}, platform_post_id) else platform_post_id end`,
    platform_url: sql<
      string | null
    >`case when ${overwriteCondition} then coalesce(${providerUrl}, platform_url) else platform_url end`,
  } as const;
}

function updatePublicationOutcome(
  input: PublicationOutcomeInput,
  overwriteCondition: RawBuilder<unknown>,
  assignments: OutcomeDeltaAssignments,
  allowedStatuses: readonly string[],
) {
  return typedSql
    .updateTable("distributions")
    .set({
      ...publicationSyncAssignments(input.outcomeStatus, input.commentsEnabled),
      ...failureAssignments(input, overwriteCondition),
      ...assignments,
      ...sharedOutcomeAssignments(input),
      updated_at: sqlNow,
    })
    .where("id", "=", input.distributionId)
    .where("status", "in", allowedStatuses)
    .returning(outcomeReturning);
}

export function updatePublishDistributionOutcome(input: PublicationOutcomeWriteInput) {
  return updatePublicationOutcome(
    input,
    sql`${input.outcomeStatus} = 'published' or status = 'processing'`,
    {
      next_attempt_at: sql`case when ${input.outcomeStatus} in ('published', 'delivered') then null when status = 'processing' and ${input.nextAttemptDelay}::integer is null then null when status = 'processing' then now() + (${input.nextAttemptDelay} * interval '1 second') else next_attempt_at end`,
      ...providerEvidenceAssignments(
        sql`${input.outcomeStatus} = 'published'`,
        input.providerPostId,
        input.providerUrl,
      ),
      provider_poll_attempts: sql`case when ${input.outcomeStatus} = 'awaiting_provider' and status = 'processing' then 0 else provider_poll_attempts end`,
      reconciliation_attempt_count: sql`case when ${input.outcomeStatus} = 'published' or status = 'processing' then 0 else reconciliation_attempt_count end`,
      status: sql`case when ${input.outcomeStatus} = 'published' then 'published' when ${input.outcomeStatus} = 'delivered' then 'delivered' when status = 'processing' then ${input.outcomeStatus} else status end`,
    },
    ["processing", "cancel_requested", "needs_reconciliation"],
  );
}

export function markCancelProviderOperationUnavailable(input: {
  readonly distributionId: string;
  readonly idempotencyKey: string;
  readonly mediaHoldSeconds: number;
}) {
  return typedSql
    .updateTable("provider_operations")
    .set({
      error_class: "ambiguous",
      last_error: "No accepted provider cancellation adapter is configured.",
      media_hold_until: sqlSecondsFromNow(input.mediaHoldSeconds),
      status: "needs_reconciliation",
      updated_at: sqlNow,
    })
    .where("distribution_id", "=", input.distributionId)
    .where("operation", "=", "cancel")
    .where("idempotency_key", "=", input.idempotencyKey);
}

export function updateCancelDistributionOutcome(input: {
  readonly distributionId: string;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly outcomeStatus: "cancelled" | "needs_reconciliation";
}) {
  return typedSql
    .updateTable("distributions")
    .set({
      error_message: input.errorMessage,
      failure_code: input.errorCode,
      failure_retryable: input.outcomeStatus === "cancelled" ? null : false,
      next_attempt_at: input.outcomeStatus === "cancelled" ? null : sqlNow,
      status: input.outcomeStatus,
      updated_at: sqlNow,
    })
    .where("id", "=", input.distributionId)
    .where("status", "=", "cancel_requested");
}

export function updateReconciliationDistributionOutcome(
  input: PublicationOutcomeWriteInput & {
    readonly providerStillProcessing: boolean;
  },
) {
  return updatePublicationOutcome(
    input,
    sql`status <> 'cancel_requested'`,
    {
      next_attempt_at: sql`case when status = 'cancel_requested' or ${input.nextAttemptDelay}::integer is null then null else now() + (${input.nextAttemptDelay} * interval '1 second') end`,
      ...providerEvidenceAssignments(sql`true`, input.providerPostId, input.providerUrl),
      provider_poll_attempts: sql`case when ${input.providerStillProcessing} and status <> 'cancel_requested' then provider_poll_attempts + 1 else provider_poll_attempts end`,
      status: sql`case when ${input.outcomeStatus} = 'delivered' then 'delivered' when status = 'cancel_requested' then status else ${input.outcomeStatus} end`,
    },
    ["awaiting_provider", "needs_reconciliation", "cancel_requested"],
  );
}
