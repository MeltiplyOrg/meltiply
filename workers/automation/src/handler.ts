import { configureJobLogging } from "./effect/index";
import type { AutomationEnv } from "./env";
import {
  runDirectProgram,
  runOutboxRelayProgram,
  scheduleEagerOutboxRelay,
  type AutomationDependencies,
  type WaitUntilExecutionContext,
} from "./handler-support";
import { createQueueHandler } from "./queue-handler";
import { createScheduledHandler } from "./scheduled-handler";

export {
  runDirectProgram,
  runOutboxRelayProgram,
  scheduleEagerOutboxRelay,
  type AutomationDependencies,
};

export interface AutomationHandler extends ExportedHandler<AutomationEnv, unknown> {
  fetch: (
    request: Request,
    env: AutomationEnv,
    ctx: WaitUntilExecutionContext,
  ) => Response | Promise<Response>;
  queue: (
    batch: MessageBatch<unknown>,
    env: AutomationEnv,
    ctx: WaitUntilExecutionContext,
  ) => void | Promise<void>;
  scheduled: (
    controller: ScheduledController | null | undefined,
    env: AutomationEnv,
    ctx: WaitUntilExecutionContext,
  ) => void | Promise<void>;
}

export function createAutomationHandler(
  dependencies: AutomationDependencies = {},
): AutomationHandler {
  const processorFor =
    dependencies.assetProcessorFor ??
    (async (env) => (await import("./assets")).createAssetJobProcessor(env));

  return {
    fetch(_request, env) {
      configureJobLogging(env);
      return Response.json({
        environment: env.ENVIRONMENT,
        service: "automation",
        status: "ok",
        version: env.VERSION,
      });
    },
    queue: createQueueHandler(dependencies, processorFor),
    scheduled: createScheduledHandler(dependencies, processorFor),
  };
}
