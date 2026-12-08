import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Input } from "alchemy/Input";

import type { ParsedStage } from "./stages";
import {
  ephemeralWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

export const oauthStateClassName = "OAuthStateCoordinator";
const stateWorkerEntry = fileURLToPath(
  new URL("../../workers/state/src/index.ts", import.meta.url),
);

export function stateWorkerName(stage: ParsedStage) {
  if (stage.kind === "staging") return "meltiply-state";
  if (stage.kind === "production") return "meltiply-state-production";
  return `meltiply-state-${stage.stage}`;
}

export function oauthStateDurableObject(scriptName?: Input<string>) {
  return Cloudflare.DurableObject("OAUTH_STATE", {
    className: oauthStateClassName,
    ...(scriptName === undefined ? { storage: "sqlite" as const } : { scriptName }),
  });
}

export function stateWorkerResource(stage: ParsedStage) {
  return Cloudflare.Worker("StateWorker", {
    name: stateWorkerName(stage),
    main: stateWorkerEntry,
    compatibility: meltiplyWorkerCompatibility,
    observability: meltiplyWorkerObservability,
    workersDev: ephemeralWorkersDev(stage),
    env: {
      OAUTH_STATE: oauthStateDurableObject(),
    },
  });
}
