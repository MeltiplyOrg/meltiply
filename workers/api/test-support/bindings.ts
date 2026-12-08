import { Context, Effect, Layer } from "effect";

import {
  apiBindings,
  Database,
  type ApiBindingServices,
  type ApiRuntimeEnv,
  type DatabaseBinding,
} from "../src/bindings";

export function databaseOf(env: ApiRuntimeEnv): DatabaseBinding {
  return Context.get(apiBindings(env), Database);
}

export function layerFor(env: ApiRuntimeEnv) {
  return Layer.succeedContext(apiBindings(env));
}

export function runnerFor(env: ApiRuntimeEnv) {
  return <A, E>(
    effect: Effect.Effect<A, E, ApiBindingServices>,
    options?: Effect.RunOptions,
  ): Promise<A> => Effect.runPromise(Effect.provideContext(effect, apiBindings(env)), options);
}
