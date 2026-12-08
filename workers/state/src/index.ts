import * as Cloudflare from "@alchemy.run/cloudflare";
import type { HttpEffect } from "alchemy/Http";
import { Effect, Layer } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  cloudflareOAuthStateStorage,
  createOAuthStateCoordinatorShape,
  stateWorkerNotFoundBody,
  type OAuthStateCoordinatorShape,
} from "./oauth-state-runtime";

export type { OAuthStatePromiseContractMatchesEffectShape } from "./oauth-state-contract";
export type { OAuthSelectionRecord } from "./oauth-state-rules";

export class OAuthStateCoordinator extends Cloudflare.DurableObject<
  OAuthStateCoordinator,
  OAuthStateCoordinatorShape
>()("OAUTH_STATE", { className: "OAuthStateCoordinator" }) {}

const OAuthStateCoordinatorLive = OAuthStateCoordinator.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.succeed(
      createOAuthStateCoordinatorShape(cloudflareOAuthStateStorage(state.storage)),
    );
  }),
);

const stateWorkerImplementation = Effect.gen(function* () {
  yield* OAuthStateCoordinator;
  return {
    fetch: Effect.suspend(() =>
      HttpServerResponse.json(stateWorkerNotFoundBody(), { status: 404 }),
    ),
  };
}).pipe(Effect.provide(Layer.mergeAll(OAuthStateCoordinatorLive, Cloudflare.Telemetry())));

export class StateWorker extends Cloudflare.Worker<
  StateWorker,
  { fetch: HttpEffect },
  OAuthStateCoordinator
>()("StateWorker") {}

const StateWorkerLive = StateWorker.make({ main: import.meta.url }, stateWorkerImplementation);

export default StateWorkerLive;
