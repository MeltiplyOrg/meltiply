import { registerNativeTracing } from "@meltiply/observability";
import { tracing } from "cloudflare:workers";

import { ApiWorker, apiWorkerImplementation } from "./alchemy-worker";

registerNativeTracing(tracing);

export default ApiWorker.make({ main: import.meta.url }, apiWorkerImplementation);
