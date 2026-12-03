import type { EffectTransactionClient } from "@meltiply/database";
import { executeTypedQuery, typedSql, type Compilable } from "@meltiply/database/typed-sql";
import { Effect } from "effect";

import {
  BRAND_PROFILE_COLUMNS,
  CHANNEL_COLUMNS,
  mapBrandProfile,
  type BrandProfileRecord,
} from "../brand-profile-rules";
import { disconnectPlatformAccountsEffect } from "../platform-service";
import type { BrandProfileQueries } from "./brand-profile-repository";
import { postgresTenantRepository } from "./postgres-tenant-repository";

const profiles = typedSql.selectFrom("brand_profiles").select(BRAND_PROFILE_COLUMNS);

const activeWorkspaceProfiles = profiles.where("org_id", "=", (eb) =>
  eb.fn<string>("public.auth_active_org_id", []),
);

const lockedProfile = (profileId: string, organizationId: string) =>
  typedSql
    .selectFrom("brand_profiles")
    .where("id", "=", profileId)
    .where("org_id", "=", organizationId)
    .forUpdate();

function brandProfileQueries(client: EffectTransactionClient): BrandProfileQueries {
  const selected = (query: Compilable<BrandProfileRecord>) =>
    executeTypedQuery(client, query).pipe(Effect.map((rows) => rows.map(mapBrandProfile)));
  const written = (query: Compilable<BrandProfileRecord>) =>
    selected(query).pipe(
      Effect.map(([profile]) => {
        if (!profile) throw new TypeError("brand profile write returned no row");
        return profile;
      }),
    );
  return {
    activeBrandProfiles: selected(
      activeWorkspaceProfiles.where("deleted_at", "is", null).orderBy("name").orderBy("id"),
    ),
    deletedBrandProfiles: selected(
      activeWorkspaceProfiles
        .where("deleted_at", "is not", null)
        .orderBy("deleted_at", "desc")
        .orderBy("id"),
    ),
    brandProfile: (profileId) =>
      selected(activeWorkspaceProfiles.where("id", "=", profileId)).pipe(
        Effect.map(([profile]) => profile ?? null),
      ),
    insertBrandProfile: (organizationId, input) =>
      written(
        typedSql
          .insertInto("brand_profiles")
          .values({
            color: input.color,
            description: input.description ?? null,
            name: input.name,
            org_id: organizationId,
          })
          .returning(BRAND_PROFILE_COLUMNS),
      ),
    updateBrandProfile: (profileId, organizationId, input) =>
      selected(
        typedSql
          .updateTable("brand_profiles")
          .set((eb) => ({
            color: input.color,
            description: input.description,
            name: input.name,
            updated_at: eb.fn<Date>("now", []),
          }))
          .where("id", "=", profileId)
          .where("org_id", "=", organizationId)
          .where("deleted_at", "is", null)
          .returning(BRAND_PROFILE_COLUMNS),
      ).pipe(Effect.map(([profile]) => profile ?? null)),
    lockBrandProfileForDeletion: (profileId, organizationId) =>
      executeTypedQuery(client, lockedProfile(profileId, organizationId).select("id")).pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    lockBrandProfileRetention: (profileId, organizationId) =>
      executeTypedQuery(
        client,
        lockedProfile(profileId, organizationId).select(["deleted_at", "purge_at"]),
      ).pipe(Effect.map(([retention]) => retention ?? null)),
    brandProfileChannels: (profileId, organizationId) =>
      executeTypedQuery(
        client,
        typedSql
          .selectFrom("platform_accounts")
          .select(CHANNEL_COLUMNS)
          .where("brand_profile_id", "=", profileId)
          .where("org_id", "=", organizationId),
      ),
    disconnectChannel: (organizationId, account) =>
      disconnectPlatformAccountsEffect(client, organizationId, [account]),
    deleteBrandProfile: (profileId, organizationId) =>
      written(
        typedSql
          .deleteFrom("brand_profiles")
          .where("id", "=", profileId)
          .where("org_id", "=", organizationId)
          .returning(BRAND_PROFILE_COLUMNS),
      ),
    restoreBrandProfile: (profileId, organizationId) =>
      written(
        typedSql
          .updateTable("brand_profiles")
          .set((eb) => ({
            deleted_at: null,
            purge_at: null,
            updated_at: eb.fn<Date>("now", []),
          }))
          .where("id", "=", profileId)
          .where("org_id", "=", organizationId)
          .returning(BRAND_PROFILE_COLUMNS),
      ),
  };
}

export const postgresBrandProfileRepository = postgresTenantRepository(brandProfileQueries);
