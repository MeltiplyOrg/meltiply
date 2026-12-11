import { typedSql, type TableRow } from "@meltiply/database/typed-sql";
import { sql } from "kysely";

export const sqlNow = sql<Date>`now()`;

export function sqlSecondsFromNow(seconds: number) {
  return sql<Date>`now() + (${seconds} * interval '1 second')`;
}

function jsonb<T>(value: T) {
  return sql<
    NonNullable<TableRow<"provider_operations">["publication_snapshot"]>
  >`${JSON.stringify(value)}::jsonb`;
}

export interface DistributionMediaCandidate {
  content_type: string | null;
  duration_sec: number | null;
  etag: string | null;
  file_size: number | null;
  height: number | null;
  object_id: string;
  object_key: string;
  rendition_id: string | null;
  width: number | null;
}

export interface DistributionMediaEntry {
  asset_id: string;
  asset_type: "image" | "video";
  candidates: DistributionMediaCandidate[];
  content_type: string | null;
  duration_sec: number | null;
  file_size: number | null;
  height: number | null;
  position: number;
  width: number | null;
}

export type DistributionClaimRow = Pick<
  TableRow<"distributions">,
  | "attachment_ids"
  | "attempt_count"
  | "brand_profile_id"
  | "description_override"
  | "hashtags"
  | "id"
  | "org_id"
  | "platform"
  | "platform_account_id"
  | "platform_post_id"
  | "post_id"
  | "provider_operation_id"
  | "provider_options"
  | "provider_poll_attempts"
  | "reconciliation_attempt_count"
  | "scheduled_at"
  | "signature_text"
  | "status"
  | "title_override"
> & {
  readonly media: DistributionMediaEntry[];
  readonly access_token: TableRow<"platform_accounts">["access_token"] | null;
  readonly connection_status: TableRow<"platform_accounts">["connection_status"] | null;
  readonly platform_user_id: TableRow<"platform_accounts">["platform_user_id"] | null;
  readonly post_default_text: TableRow<"posts">["default_text"];
  readonly post_title: TableRow<"posts">["title"];
  readonly refresh_token: TableRow<"platform_accounts">["refresh_token"] | null;
  readonly token_expires_at: TableRow<"platform_accounts">["token_expires_at"];
};

const distributionMediaComposition = sql<DistributionMediaEntry[]>`(
  SELECT coalesce(jsonb_agg(entry ORDER BY entry.sort_key), '[]'::jsonb) AS media
  FROM (
    SELECT attachment.asset_id,
           CASE
             WHEN distribution.attachment_ids IS NULL THEN attachment.position
             ELSE array_position(distribution.attachment_ids, attachment.asset_id)
           END AS sort_key,
           attachment.position, asset.asset_type,
           asset.mime_type AS content_type,
           asset.file_size, asset.duration_sec, asset.width,
           asset.height,
           coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'rendition_id', rendition.id,
                 'object_id', object.id,
                 'object_key', object.r2_key,
                 'content_type', object.content_type,
                 'file_size', object.bytes,
                 'etag', object.etag,
                 'width', object.width,
                 'height', object.height,
                 'duration_sec', object.duration_sec
               )
               ORDER BY
                 CASE object.kind WHEN 'rendition' THEN 0 ELSE 1 END,
                 object.bytes, object.id
             )
             FILTER (WHERE object.id IS NOT NULL AND asset.status = 'ready'),
             '[]'::jsonb
           ) AS candidates
    FROM post_attachments AS attachment
    JOIN assets AS asset ON asset.id = attachment.asset_id
    LEFT JOIN asset_renditions AS rendition
      ON rendition.asset_id = asset.id AND rendition.status = 'ready'
    LEFT JOIN asset_objects AS object
      ON object.id = rendition.object_id AND object.status = 'ready'
    WHERE attachment.post_id = distribution.post_id
      AND (distribution.attachment_ids IS NULL
           OR attachment.asset_id = ANY (distribution.attachment_ids))
    GROUP BY attachment.position, attachment.asset_id,
             asset.asset_type, asset.mime_type, asset.file_size,
             asset.duration_sec, asset.width, asset.height,
             asset.status, distribution.attachment_ids
  ) AS entry
)`;

export function lockDistributionForAttempt(distributionId: string, organizationId: string) {
  return typedSql
    .selectFrom("distributions as distribution")
    .innerJoin("posts as post", "post.id", "distribution.post_id")
    .innerJoin("organizations as organization", "organization.id", "distribution.org_id")
    .leftJoin("platform_accounts as account", "account.id", "distribution.platform_account_id")
    .select([
      "distribution.attachment_ids",
      "distribution.attempt_count",
      "distribution.brand_profile_id",
      "distribution.description_override",
      "distribution.hashtags",
      "distribution.id",
      "distribution.org_id",
      "distribution.platform",
      "distribution.platform_account_id",
      "distribution.platform_post_id",
      "distribution.post_id",
      "distribution.provider_operation_id",
      "distribution.provider_options",
      "distribution.provider_poll_attempts",
      "distribution.reconciliation_attempt_count",
      "distribution.scheduled_at",
      "distribution.signature_text",
      "distribution.status",
      "distribution.title_override",
      "post.title as post_title",
      "post.default_text as post_default_text",
      "account.access_token",
      "account.refresh_token",
      "account.connection_status",
      "account.token_expires_at",
      "account.platform_user_id",
      distributionMediaComposition.as("media"),
    ])
    .where("distribution.id", "=", distributionId)
    .where("distribution.org_id", "=", organizationId)
    .forUpdate("distribution");
}

export function latestPublicationSnapshot<Snapshot>(distributionId: string) {
  return typedSql
    .selectFrom("provider_operations")
    .select("publication_snapshot")
    .where("distribution_id", "=", distributionId)
    .where("operation", "=", "publish")
    .where("publication_snapshot", "is not", null)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .$castTo<{ readonly publication_snapshot: Snapshot | null }>();
}

export function insertProviderOperationIntent<Snapshot>(input: {
  readonly distributionId: string;
  readonly frozenAssetIds: string[];
  readonly idempotencyKey: string;
  readonly mediaHoldSeconds: number;
  readonly operation: "cancel" | "publish" | "reconcile";
  readonly organizationId: string;
  readonly snapshot: Snapshot;
}) {
  const base = typedSql.insertInto("provider_operations").values({
    distribution_id: input.distributionId,
    idempotency_key: input.idempotencyKey,
    media_asset_ids: input.frozenAssetIds,
    media_hold_until: sqlSecondsFromNow(input.mediaHoldSeconds),
    operation: input.operation,
    org_id: input.organizationId,
    publication_snapshot: jsonb(input.snapshot),
    status: "started",
  });
  const conflicted =
    input.operation === "reconcile"
      ? base.onConflict((conflict) =>
          conflict.columns(["distribution_id", "operation", "idempotency_key"]).doUpdateSet({
            attempt_count: sql<number>`provider_operations.attempt_count + 1`,
            completed_at: null,
            error_class: null,
            last_error: null,
            media_asset_ids: input.frozenAssetIds,
            media_hold_until: sqlSecondsFromNow(input.mediaHoldSeconds),
            status: "started",
            updated_at: sqlNow,
          }),
        )
      : base.onConflict((conflict) =>
          conflict.columns(["distribution_id", "operation", "idempotency_key"]).doNothing(),
        );
  return conflicted.returning("id");
}

export function insertProviderOperationMedia(
  rows: ReadonlyArray<{
    readonly asset_id: string;
    readonly brand_profile_id: string;
    readonly distribution_id: string;
    readonly object_id: string | null;
    readonly object_key: string;
    readonly operation_id: string;
    readonly org_id: string;
    readonly position: number;
    readonly rendition_id: string | null;
  }>,
) {
  return typedSql
    .insertInto("provider_operation_media")
    .values(rows)
    .onConflict((conflict) => conflict.doNothing());
}

export function parkDistributionForRateLimit(distributionId: string, parkSeconds: number) {
  return typedSql
    .updateTable("distributions")
    .set({
      error_message: null,
      failure_code: null,
      failure_retryable: null,
      next_attempt_at: sqlSecondsFromNow(parkSeconds),
      status: "queued",
      updated_at: sqlNow,
    })
    .where("id", "=", distributionId)
    .where("status", "in", ["queued", "processing", "scheduled"]);
}

// Suspension/freeze gate: the distribution is settled as a retryable failure
// (a user retry after unsuspension re-enters through the API gate) and no
// provider intent is recorded, so the halt leaves a clear audit trail.
export function failBlockedDistribution(
  distributionId: string,
  failureCode: "publishing_frozen" | "workspace_suspended",
  message: string,
) {
  return typedSql
    .updateTable("distributions")
    .set({
      error_message: message,
      failure_code: failureCode,
      failure_retryable: true,
      next_attempt_at: null,
      status: "failed",
      updated_at: sqlNow,
    })
    .where("id", "=", distributionId)
    .where("status", "in", ["processing", "queued", "scheduled"]);
}

export function failUnavailableDistributionMedia(distributionId: string) {
  return typedSql
    .updateTable("distributions")
    .set({
      error_message: "One or more selected attachments are no longer available on the post.",
      failure_code: "provider_media_unavailable",
      failure_retryable: false,
      next_attempt_at: null,
      status: "failed",
      updated_at: sqlNow,
    })
    .where("id", "=", distributionId)
    .where("status", "in", ["queued", "scheduled"]);
}

export function markProviderOperationIntentAmbiguous(input: {
  readonly distributionId: string;
  readonly idempotencyKey: string;
  readonly operation: "cancel" | "publish" | "reconcile";
}) {
  return typedSql
    .updateTable("provider_operations")
    .set({
      completed_at: null,
      error_class: "ambiguous",
      last_error: "A prior provider operation did not record a durable outcome.",
      status: "needs_reconciliation",
      updated_at: sqlNow,
    })
    .where("distribution_id", "=", input.distributionId)
    .where("operation", "=", input.operation)
    .where("idempotency_key", "=", input.idempotencyKey)
    .where("status", "=", "started");
}

export function markDistributionOutcomeAmbiguous(distributionId: string) {
  return typedSql
    .updateTable("distributions")
    .set({
      error_message: "The provider outcome requires reconciliation.",
      failure_code: "provider_outcome_ambiguous",
      failure_retryable: false,
      next_attempt_at: sqlNow,
      status: "needs_reconciliation",
      updated_at: sqlNow,
    })
    .where("id", "=", distributionId)
    .where("status", "not in", ["delivered", "published", "cancelled"]);
}

export function markDistributionAttempt(
  distributionId: string,
  operation: "cancel" | "publish" | "reconcile",
) {
  return typedSql
    .updateTable("distributions")
    .set((eb) => ({
      attempt_count: sql<number>`attempt_count + ${operation === "publish" ? 1 : 0}`,
      last_attempt_at: sqlNow,
      reconciliation_attempt_count: sql<number>`reconciliation_attempt_count + ${operation === "reconcile" ? 1 : 0}`,
      status: eb
        .case()
        .when(eb.val(operation), "=", "publish")
        .then("processing")
        .when(eb.val(operation), "=", "cancel")
        .then("cancel_requested")
        .else(eb.ref("status"))
        .end(),
      updated_at: sqlNow,
    }))
    .where("id", "=", distributionId);
}

export function updateProviderOperationOutcome(input: {
  readonly completedStatus: "failed" | "needs_reconciliation" | "started" | "succeeded";
  readonly distributionId: string;
  readonly errorClass: string | null;
  readonly idempotencyKey: string;
  readonly lastError: string | null;
  readonly mediaHoldSeconds: number;
  readonly operation: "cancel" | "publish" | "reconcile";
  readonly providerOperationId: string | null;
  readonly providerPostId: string | null;
  readonly providerUrl: string | null;
}) {
  return typedSql
    .updateTable("provider_operations")
    .set({
      completed_at:
        input.completedStatus === "succeeded" || input.completedStatus === "failed" ? sqlNow : null,
      error_class: input.errorClass,
      last_error: input.lastError,
      media_hold_until: sqlSecondsFromNow(input.mediaHoldSeconds),
      provider_operation_id: input.providerOperationId,
      provider_post_id: input.providerPostId,
      provider_url: input.providerUrl,
      status: input.completedStatus,
      updated_at: sqlNow,
    })
    .where("distribution_id", "=", input.distributionId)
    .where("operation", "=", input.operation)
    .where("idempotency_key", "=", input.idempotencyKey);
}
