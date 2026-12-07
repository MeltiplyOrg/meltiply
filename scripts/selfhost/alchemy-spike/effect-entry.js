import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import { Worker } from "@alchemy.run/cloudflare";
import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import { runHttpProbe, writeMarker } from "./probe-shared.js";

class SpikeProbeError extends Data.TaggedError("SpikeProbeError") {}
const probeError = (message) => (cause) => new SpikeProbeError({ cause, message });

const durableConstructor = Effect.succeed(
  Effect.gen(function* () {
    const state = yield* DurableObjectState;
    return {
      put: (value) =>
        Effect.tryPromise({
          catch: probeError("Effect Durable Object write failed"),
          try: () => state.raw.storage.put("value", value),
        }).pipe(Effect.as(value)),
      get: () =>
        Effect.tryPromise({
          catch: probeError("Effect Durable Object read failed"),
          try: () => state.raw.storage.get("value"),
        }),
    };
  }),
);

const fetchHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "http://spike");
  if (url.pathname !== "/probe") return HttpServerResponse.empty({ status: 404 });
  const env = yield* WorkerEnvironment;
  const result = yield* Effect.tryPromise({
    catch: probeError("Effect spike probe failed"),
    try: () => runHttpProbe(env, "effect"),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ form: "effect", status: "error", error: error.message }),
    ),
  );
  return yield* HttpServerResponse.json(result);
});

const program = Effect.gen(function* () {
  const runtime = yield* RuntimeContext;
  yield* runtime.export("SpikeEffectDurableObject", {
    kind: "durableObject",
    constructor: durableConstructor,
    services: Context.empty(),
  });
  yield* runtime.export("SpikeWorkflow", {
    kind: "workflow",
    make: (env) =>
      Effect.succeed((input) =>
        Effect.tryPromise({
          catch: probeError("Effect workflow marker write failed"),
          try: async () => {
            const workflowInput = input;
            await writeMarker(env, "workflow", workflowInput.value);
            return workflowInput.value;
          },
        }),
      ),
  });
  yield* runtime.listen((event) => {
    if (event?.type !== "queue") return;
    return Effect.tryPromise({
      catch: probeError("Effect queue marker write failed"),
      try: async () => {
        for (const message of event.input.messages) {
          await writeMarker(event.env, "queue", message.body.value);
          message.ack();
        }
      },
    });
  });
  return { fetch: fetchHandler };
});

export default class EffectSpike extends Worker()(
  "EffectSpike",
  { main: import.meta.url },
  program,
) {}
