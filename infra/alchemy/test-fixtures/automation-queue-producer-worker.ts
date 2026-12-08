import * as Cloudflare from "@alchemy.run/cloudflare";
import type { HttpEffect } from "alchemy/Http";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export class AutomationQueueProducer extends Cloudflare.Worker<
  AutomationQueueProducer,
  { fetch: HttpEffect<RuntimeContext> }
>()("AutomationQueueProducer") {}

const implementation = Effect.gen(function* () {
  const queue = yield* Cloudflare.Queues.Queue.ref("AssetProcessingQueue");
  const writer = yield* Cloudflare.Queues.WriteQueue(queue);
  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const body = yield* request.json;
      yield* writer.send(body).pipe(Effect.orDie);
      return yield* HttpServerResponse.json({ accepted: true }, { status: 202 });
    }),
  };
}).pipe(Effect.provide(Cloudflare.Queues.WriteQueueBinding));

const AutomationQueueProducerLive = AutomationQueueProducer.make(
  { main: import.meta.url },
  implementation,
);

export default AutomationQueueProducerLive;
