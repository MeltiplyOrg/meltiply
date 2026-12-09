import * as Cloudflare from "@alchemy.run/cloudflare";
import { env as workerEnv } from "cloudflare:workers";
import { Effect, Layer } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  automationEnv,
  AutomationWorker,
  automationWorkerImplementation,
} from "../src/alchemy-worker";
import { createAutomationHandler } from "../src/handler";
import { AutomationQueueEventSourceLive } from "../src/queue-event-source";

import { createControlledProviderRegistry } from "./controlled-provider";

const env = automationEnv(workerEnv);
if (!env.ASSETS) {
  throw new TypeError("controlled acceptance entry requires the shared ASSETS binding");
}
const providerRegistry = createControlledProviderRegistry({ bucket: env.ASSETS });
const scheduled = createAutomationHandler({ providerRegistry }).scheduled;

const acceptanceImplementation = automationWorkerImplementation({ providerRegistry }).pipe(
  Effect.map((worker) => ({
    ...worker,
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "https://automation.internal");
      if (url.pathname !== "/__test__/scheduled" || request.method !== "POST") {
        return yield* worker.fetch;
      }
      const event = yield* Cloudflare.WorkerExecutionContext;
      const cron = url.searchParams.get("cron") ?? "0 * * * *";
      yield* Effect.promise(async () =>
        scheduled({ cron, noRetry() {}, scheduledTime: Date.now() }, env, event.raw),
      );
      return HttpServerResponse.empty({ status: 204 });
    }),
  })),
);

export default AutomationWorker.make(
  { main: import.meta.url },
  acceptanceImplementation.pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Queues.WriteQueueBinding,
        Cloudflare.Telemetry(),
        AutomationQueueEventSourceLive,
        Cloudflare.Workers.CronEventSourceLive,
      ),
    ),
  ),
);
