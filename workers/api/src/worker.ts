import { configureLogSampling } from "@meltiply/observability";

import { createApiApp, type ApiDependencies } from "./app";
import type { ApiRuntimeEnv } from "./bindings";

type HostExecutionContext = Parameters<ReturnType<typeof createApiApp>["fetch"]>[2];

export function createApiHandler(dependencies: ApiDependencies = {}) {
  const app = createApiApp(dependencies);
  return (request: Request, env: ApiRuntimeEnv, executionContext: HostExecutionContext) => {
    configureLogSampling(env.LOG_SAMPLE_RATE);
    return app.fetch(request, env, executionContext);
  };
}
