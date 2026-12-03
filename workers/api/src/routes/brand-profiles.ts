import { Effect, Option, Schema } from "effect";
import type { Hono } from "hono";

import { requireActor } from "../authorization";
import { auditActorFromResolved, recordWorkspaceAuditOnceBestEffort } from "../audit";
import * as contract from "../contract/brand-profiles";
import { registerMutation, registerQuery } from "../contract/register";
import { fromPromise } from "../effect/route";
import type { ApiWorkerEnvironment } from "../env";
import type { CoreRouteServices } from "./shared";

const CreatedBrandProfile = Schema.Struct({ id: Schema.String });

export function registerBrandProfileRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  registerQuery(app, contract.listBrandProfiles, (c) =>
    Effect.gen(function* () {
      const brandProfileService = yield* fromPromise(services.brandProfiles);
      const profiles = yield* brandProfileService.listBrandProfiles(c.env, requireActor(c).claims);
      return { profiles };
    }),
  );

  registerMutation(app, contract.createBrandProfile, (c, { body, idempotencyKey: key }) =>
    Effect.gen(function* () {
      const brandProfileService = yield* fromPromise(services.brandProfiles);
      const result = yield* brandProfileService.createBrandProfile(
        c.env,
        requireActor(c).claims,
        body,
        key,
      );
      const actor = requireActor(c);
      const created = result.replayed
        ? Schema.decodeUnknownOption(CreatedBrandProfile)(result.value)
        : Option.some(result.value);
      if (Option.isSome(created)) {
        yield* recordWorkspaceAuditOnceBestEffort(
          c.env,
          {
            action: "brand_profile.created",
            actor: auditActorFromResolved(actor),
            after: result.value,
            orgId: actor.workspace.id,
            targetId: created.value.id,
            targetType: "brand_profile",
          },
          "brand-profile.create",
          key,
        );
      }
      return result;
    }),
  );

  registerQuery(app, contract.listDeletedBrandProfiles, (c) =>
    Effect.gen(function* () {
      const brandProfileService = yield* fromPromise(services.brandProfiles);
      const profiles = yield* brandProfileService.listDeletedBrandProfiles(
        c.env,
        requireActor(c).claims,
      );
      return { profiles };
    }),
  );

  registerQuery(app, contract.getBrandProfile, (c, { profile_id: profileId }) =>
    Effect.gen(function* () {
      const brandProfileService = yield* fromPromise(services.brandProfiles);
      return yield* brandProfileService.getBrandProfile(c.env, requireActor(c).claims, profileId);
    }),
  );

  registerMutation(
    app,
    contract.updateBrandProfile,
    (c, { body, idempotencyKey: key, params: { profile_id: profileId } }) =>
      Effect.gen(function* () {
        const brandProfileService = yield* fromPromise(services.brandProfiles);
        const result = yield* brandProfileService.updateBrandProfile(
          c.env,
          requireActor(c).claims,
          profileId,
          body,
          key,
        );
        const actor = requireActor(c);
        yield* recordWorkspaceAuditOnceBestEffort(
          c.env,
          {
            action: "brand_profile.updated",
            actor: auditActorFromResolved(actor),
            after: result.value,
            orgId: actor.workspace.id,
            targetId: profileId,
            targetType: "brand_profile",
          },
          "brand-profile.update",
          key,
        );
        return result;
      }),
  );

  registerMutation(
    app,
    contract.deleteBrandProfile,
    (c, { idempotencyKey: key, params: { profile_id: profileId } }) =>
      Effect.gen(function* () {
        const brandProfileService = yield* fromPromise(services.brandProfiles);
        const result = yield* brandProfileService.deleteBrandProfile(
          c.env,
          requireActor(c).claims,
          profileId,
          key,
        );
        const actor = requireActor(c);
        yield* recordWorkspaceAuditOnceBestEffort(
          c.env,
          {
            action: "brand_profile.deleted",
            actor: auditActorFromResolved(actor),
            after: result.value,
            orgId: actor.workspace.id,
            targetId: profileId,
            targetType: "brand_profile",
          },
          "brand-profile.delete",
          key,
        );
        return result;
      }),
  );

  registerMutation(
    app,
    contract.restoreBrandProfile,
    (c, { idempotencyKey: key, params: { profile_id: profileId } }) =>
      Effect.gen(function* () {
        const brandProfileService = yield* fromPromise(services.brandProfiles);
        const result = yield* brandProfileService.restoreBrandProfile(
          c.env,
          requireActor(c).claims,
          profileId,
          key,
        );
        const actor = requireActor(c);
        yield* recordWorkspaceAuditOnceBestEffort(
          c.env,
          {
            action: "brand_profile.restored",
            actor: auditActorFromResolved(actor),
            after: result.value,
            orgId: actor.workspace.id,
            targetId: profileId,
            targetType: "brand_profile",
          },
          "brand-profile.restore",
          key,
        );
        return result;
      }),
  );
}
