import * as Cloudflare from "@alchemy.run/cloudflare";
import type { HttpEffect } from "alchemy/Http";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { ApiRuntimeEnv } from "./bindings";
import { createApiHandler } from "./worker";

function assertApiEnv(env: object): asserts env is ApiRuntimeEnv {
  const candidate = env as { readonly ENVIRONMENT?: unknown };
  if (typeof candidate.ENVIRONMENT !== "string") {
    throw new TypeError("api worker environment is missing ENVIRONMENT");
  }
}

export type ApiWorkerShape = {
  readonly fetch: HttpEffect<RuntimeContext | Cloudflare.Request>;
};

export class ApiWorker extends Cloudflare.Worker<ApiWorker, ApiWorkerShape>()("ApiWorker") {}

export const apiWorkerImplementationWith = (
  createHandler: () => ReturnType<typeof createApiHandler>,
) =>
  Effect.sync(() => {
    const handler = createHandler();
    return {
      fetch: Effect.gen(function* () {
        const event = yield* Cloudflare.WorkerExecutionContext;
        const env = yield* event.env;
        assertApiEnv(env);
        const request = yield* Cloudflare.Request;
        const response = yield* Effect.promise(async () => handler(request, env, event.raw));
        return HttpServerResponse.raw(response);
      }),
    };
  }).pipe(Effect.provide(Cloudflare.Telemetry()));

export const apiWorkerImplementation = apiWorkerImplementationWith(() => createApiHandler());
