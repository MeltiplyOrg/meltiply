import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Input } from "alchemy/Input";

import * as Effect from "effect/Effect";
import StateWorkerLive, { StateWorker } from "../../workers/state/src/index";
import { dnsStageSuffix } from "./dns-stage";
import type { ParsedStage } from "./stages";
import {
  ephemeralWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

export const oauthStateClassName = "OAuthStateCoordinator";
export function stateWorkerName(stage: ParsedStage) {
  if (stage.kind === "staging") return "meltiply-state";
  if (stage.kind === "production") return "meltiply-state-production";
  return `meltiply-state-${dnsStageSuffix(stage)}`;
}

export function oauthStateDurableObject(scriptName?: Input<string>) {
  return Cloudflare.DurableObject("OAUTH_STATE", {
    className: oauthStateClassName,
    ...(scriptName === undefined ? { storage: "sqlite" as const } : { scriptName }),
  });
}

export function stateWorkerResource(stage: ParsedStage) {
  return Effect.gen(function* () {
    const worker = yield* StateWorker;
    worker.Props = {
      ...worker.Props,
      name: stateWorkerName(stage),
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: ephemeralWorkersDev(stage),
      env: {
        OAUTH_STATE: oauthStateDurableObject(),
      },
    };
    return worker;
  }).pipe(Effect.provide(StateWorkerLive));
}
