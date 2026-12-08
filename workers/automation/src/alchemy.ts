import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";
import { AutomationWorker, automationWorkerImplementation } from "./alchemy-worker";
import { AutomationQueueEventSourceLive } from "./queue-event-source";

export { MediaProcessorContainer } from "./native-processor-container";

export const AutomationWorkerLive = AutomationWorker.make(
  { main: import.meta.url },
  automationWorkerImplementation().pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Queues.WriteQueueBinding,
        Cloudflare.Telemetry(),
        AutomationQueueEventSourceLive,
        Cloudflare.Workers.CronEventSourceLive,
      ),
    ),
  ),
);

export default AutomationWorkerLive;
