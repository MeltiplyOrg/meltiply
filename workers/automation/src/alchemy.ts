import * as Cloudflare from "@alchemy.run/cloudflare";
import { tracing } from "cloudflare:workers";
import { Effect, Layer } from "effect";
import { registerNativeTracing } from "@meltiply/observability";
import { AutomationWorker, automationWorkerImplementation } from "./alchemy-worker";
import { AutomationQueueEventSourceLive } from "./queue-event-source";

export { MediaProcessorContainer, ReplyWorkflow } from "./index";

registerNativeTracing(tracing);

export const AutomationWorkerLive = AutomationWorker.make(
  { main: import.meta.url },
  automationWorkerImplementation().pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Queues.WriteQueueBinding,
        Cloudflare.Telemetry(),
        AutomationQueueEventSourceLive,
      ),
    ),
  ),
);

export default AutomationWorkerLive;
