import * as Cloudflare from "@alchemy.run/cloudflare";
import { createObjectStoreFromEnv } from "@meltiply/storage";
import { Effect } from "effect";

import { runAssetProcessingSteps, type AssetWorkflowStepConfig } from "./asset-workflow-runtime";
import type { AutomationEnv } from "./env";
import type { AutomationError } from "./errors";
import { isAssetWorkflowPayload } from "./messages";

export function assetWorkflowEffect(env: AutomationEnv) {
  return Effect.gen(function* () {
    const event = yield* Cloudflare.Workflows.WorkflowEvent;
    const payload: unknown = event.payload;
    if (!isAssetWorkflowPayload(payload)) {
      return yield* Effect.die(new TypeError("AssetWorkflow accepts only asset.workflow payloads"));
    }
    const runner = {
      run: <W extends Rpc.Serializable<W>>(
        name: string,
        config: AssetWorkflowStepConfig,
        step: () => Effect.Effect<W, AutomationError>,
      ) => Cloudflare.Workflows.task(name, step(), config),
    };
    return yield* runAssetProcessingSteps(
      runner,
      env,
      createObjectStoreFromEnv(env),
      payload,
      event.instanceId,
    );
  });
}
