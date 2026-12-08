import { createProviderServiceLive } from "@meltiply/providers";
import { Effect } from "effect";
import type { Hono } from "hono";

import { requireActor } from "../authorization";
import { endBroadcastEffect, readBroadcastEffect } from "../broadcast-service";
import * as contract from "../contract/distributions";
import { NoContentResult } from "../contract/operation";
import { registerMutation, registerQuery } from "../contract/register";
import { fromPromise } from "../effect/route";
import type { ApiWorkerEnvironment } from "../bindings";
import type { CoreRouteServices } from "./shared";

function patch(body: contract.UpdateDistributionInput) {
  return {
    ...(body.scheduled_at !== undefined ? { scheduledAt: new Date(body.scheduled_at) } : {}),
    ...(body.title_override !== undefined ? { titleOverride: body.title_override } : {}),
    ...(body.description_override !== undefined
      ? { descriptionOverride: body.description_override }
      : {}),
    ...(body.hashtags !== undefined ? { hashtags: body.hashtags } : {}),
  };
}

export function registerDistributionRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  const providers = () => createProviderServiceLive(services.registry());

  registerQuery(app, contract.listDistributions, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.listDistributions(c.env, requireActor(c).claims, {
        ...(query.post_id ? { postId: query.post_id } : {}),
        ...(query.brand_profile_id ? { brandProfileId: query.brand_profile_id } : {}),
        end: query.end === undefined ? undefined : new Date(query.end),
        limit: query.limit,
        offset: query.offset,
        ...(query.platform ? { platform: query.platform } : {}),
        ...(query.status ? { status: query.status } : {}),
        start: query.start === undefined ? undefined : new Date(query.start),
      });
    }),
  );

  registerQuery(
    app,
    contract.getBroadcast,
    (c, { distribution_id: distributionId }) =>
      readBroadcastEffect(c.env, requireActor(c).claims, distributionId, c.get("requestId")),
    providers,
  );

  registerMutation(
    app,
    contract.endBroadcast,
    (c, { params }) =>
      Effect.gen(function* () {
        const value = yield* endBroadcastEffect(
          c.env,
          requireActor(c).claims,
          params.distribution_id,
          c.get("requestId"),
        );
        return { replayed: false as const, value };
      }),
    providers,
  );

  registerQuery(app, contract.getDistribution, (c, { distribution_id: distributionId }) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.getDistribution(c.env, requireActor(c).claims, distributionId);
    }),
  );

  registerMutation(
    app,
    contract.updateScheduledDistribution,
    (c, { body, idempotencyKey, params }) =>
      Effect.gen(function* () {
        const core = yield* fromPromise(services.service);
        return yield* core.updateDistribution(
          c.env,
          requireActor(c).claims,
          params.distribution_id,
          patch(body),
          idempotencyKey,
          c.get("traceparent"),
        );
      }),
  );

  registerMutation(app, contract.cancelDistribution, (c, { idempotencyKey, params }) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const result = yield* core.cancelDistribution(
        c.env,
        requireActor(c).claims,
        params.distribution_id,
        idempotencyKey,
        c.get("requestId"),
        c.get("traceparent"),
      );
      return result.status === 204 ? new NoContentResult(result.replayed) : result;
    }),
  );

  registerMutation(app, contract.retryDistribution, (c, { idempotencyKey, params }) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.retryDistribution(
        c.env,
        requireActor(c).claims,
        params.distribution_id,
        idempotencyKey,
        c.get("requestId"),
        c.get("traceparent"),
      );
    }),
  );

  registerQuery(app, contract.listCalendarEvents, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const events = yield* core.calendar(
        c.env,
        requireActor(c).claims,
        new Date(query.start),
        new Date(query.end),
        query.limit,
        query.brand_profile_id,
      );
      return { events };
    }),
  );
}
