import { Effect, type Scope } from "effect";

import { ApiClientService, buildLiveApiClientService } from "./api-client";
import { runQueryEffect, type RunQueryEffectOptions } from "./runtime";
import type { SessionScope } from "./session-scope";

export type FrontendServices = ApiClientService;

export function runFrontendEffect<A, E>(
  scope: SessionScope,
  program: Effect.Effect<A, E, FrontendServices | Scope.Scope>,
  options?: RunQueryEffectOptions,
): Promise<A> {
  return runQueryEffect(
    Effect.provideService(program, ApiClientService, buildLiveApiClientService(scope.workspaceId)),
    options,
  );
}
