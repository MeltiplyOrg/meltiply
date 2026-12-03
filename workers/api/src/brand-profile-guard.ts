import { Effect } from "effect";
import type { DatabaseError } from "@meltiply/domain";
import type { EffectTransactionClient } from "@meltiply/database";
import { executeTypedQuery, typedSql, type TableRow } from "@meltiply/database/typed-sql";

import { CoreApiError } from "./api-errors";

export function inactiveBrandProfileError(
  row: { deleted_at: TableRow<"brand_profiles">["deleted_at"] | string } | undefined,
): CoreApiError | null {
  if (!row) {
    return new CoreApiError(404, "brand_profile_not_found", "The brand profile was not found.");
  }
  if (row.deleted_at !== null) {
    return new CoreApiError(
      409,
      "brand_profile_deleted",
      "The brand profile is deleted and cannot accept new data.",
    );
  }
  return null;
}

export function requireActiveBrandProfileEffect(
  client: EffectTransactionClient,
  organizationId: string,
  brandProfileId: string,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return executeTypedQuery(
    client,
    typedSql
      .selectFrom("brand_profiles")
      .select("deleted_at")
      .where("id", "=", brandProfileId)
      .where("org_id", "=", organizationId),
  ).pipe(
    Effect.flatMap(([row]) => {
      const rejection = inactiveBrandProfileError(row);
      return rejection ? Effect.fail(rejection) : Effect.void;
    }),
  );
}

export function activeBrandProfilePredicate(brandProfileColumn: string): string {
  return `EXISTS (
      SELECT 1
      FROM brand_profiles bp
      WHERE bp.id = ${brandProfileColumn}
        AND bp.deleted_at IS NULL
    )`;
}
