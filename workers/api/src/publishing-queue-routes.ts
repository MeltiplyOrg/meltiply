import { Effect } from "effect";
import type { Hono } from "hono";

import { requireActor } from "./authorization";
import * as contract from "./contract/queues";
import { NoContentResult } from "./contract/operation";
import { registerMutation, registerQuery } from "./contract/register";
import type { ApiWorkerEnvironment } from "./bindings";
import { fromPromise } from "./effect/route";
import type { PublishingQueueApiService } from "./publishing-queue-service";

export function registerPublishingQueueRoutes(
  app: Hono<ApiWorkerEnvironment>,
  configured?: PublishingQueueApiService,
): void {
  let servicePromise: Promise<PublishingQueueApiService> | undefined;
  const queues = async (): Promise<PublishingQueueApiService> => {
    if (configured) return configured;
    servicePromise ??= import("./publishing-queue-service").then((module) =>
      module.createPublishingQueueApiService(),
    );
    return servicePromise;
  };

  registerQuery(app, contract.listQueues, (c, _params, query) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      return yield* api.list(
        c.env,
        requireActor(c).claims,
        query.brand_profile_id,
        query.limit,
        query.cursor,
      );
    }),
  );

  registerQuery(app, contract.getQueue, (c, { queue_id: id }) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      return yield* api.get(c.env, requireActor(c).claims, id);
    }),
  );

  registerMutation(app, contract.createQueue, (c, { body, idempotencyKey }) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      return yield* api.createQueue(c.env, requireActor(c).claims, body, idempotencyKey);
    }),
  );

  registerMutation(app, contract.updateQueue, (c, { body, idempotencyKey, params }) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      return yield* api.updateQueue(
        c.env,
        requireActor(c).claims,
        params.queue_id,
        body,
        idempotencyKey,
      );
    }),
  );

  registerMutation(app, contract.deleteQueue, (c, { body, idempotencyKey, params }) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      const result = yield* api.deleteQueue(
        c.env,
        requireActor(c).claims,
        params.queue_id,
        body,
        idempotencyKey,
      );
      return new NoContentResult(result.replayed);
    }),
  );

  registerMutation(app, contract.removePostFromQueue, (c, { body, idempotencyKey, params }) =>
    Effect.gen(function* () {
      const api = yield* fromPromise(queues);
      return yield* api.removePost(
        c.env,
        requireActor(c).claims,
        params.queue_id,
        params.post_id,
        body.brand_profile_id,
        idempotencyKey,
      );
    }),
  );
}
