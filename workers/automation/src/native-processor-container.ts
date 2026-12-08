import { DurableObject } from "cloudflare:workers";

import type { AutomationEnv } from "./env";
import {
  PROCESSOR_INACTIVITY_TIMEOUT_MS,
  type MediaProcessorRpcOutcome,
  type NativeProcessorJob,
} from "./native-processor";
import {
  createMediaProcessorRuntime,
  type MediaProcessorRuntime,
} from "./native-processor-runtime";

export class MediaProcessorContainer extends DurableObject<AutomationEnv> {
  readonly #runtime: MediaProcessorRuntime;

  constructor(ctx: DurableObjectState, env: AutomationEnv) {
    super(ctx, env);
    this.#runtime = createMediaProcessorRuntime(ctx);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(PROCESSOR_INACTIVITY_TIMEOUT_MS),
      );
    }
  }

  process(job: NativeProcessorJob): Promise<MediaProcessorRpcOutcome> {
    return this.#runtime.process(job);
  }
}
