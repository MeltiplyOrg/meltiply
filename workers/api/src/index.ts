import { tracing } from "cloudflare:workers";
import { registerNativeTracing } from "@meltiply/observability";

import type { ApiRuntimeEnv } from "./bindings";
import { createApiHandler } from "./worker";

registerNativeTracing(tracing);

export default {
  fetch: createApiHandler(),
} satisfies ExportedHandler<ApiRuntimeEnv>;
