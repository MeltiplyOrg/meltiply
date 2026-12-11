import {
  tracing,
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { registerNativeTracing } from "@meltiply/observability";
import { createObjectStoreFromEnv } from "@meltiply/storage";

import { Cause, Effect, Exit, Layer } from "effect";

import { runAssetProcessingSteps, type AssetWorkflowStepRunner } from "./asset-workflow-runtime";
import { configureJobLogging, runJobProgram } from "./effect/index";
import { toAutomationError } from "./errors";
import type { AutomationEnv } from "./env";
import {
  isAssetWorkflowPayload,
  isReplyWorkflowPayload,
  type AssetWorkflowPayload,
  type ReplyWorkflowPayload,
} from "./messages";
import { relayOutboxDirect, requestCommentsSyncDirect } from "./direct-methods";
import { createAutomationHandler } from "./handler";
import type { OutboxRelayResult } from "./outbox";
import {
  replyWorkflowStepConfig,
  replyWorkflowStepName,
  runReplyWorkflowStep,
} from "./reply-workflow-runtime";

registerNativeTracing(tracing);

export class ReplyWorkflow extends WorkflowEntrypoint<AutomationEnv, ReplyWorkflowPayload> {
  async run(event: Readonly<WorkflowEvent<ReplyWorkflowPayload>>, step: WorkflowStep) {
    configureJobLogging(this.env);
    if (!isReplyWorkflowPayload(event.payload)) {
      throw new TypeError("ReplyWorkflow accepts only reply.workflow payloads");
    }
    return step.do(replyWorkflowStepName, replyWorkflowStepConfig, async () =>
      runReplyWorkflowStep(event, { ...this.env }, this.ctx),
    );
  }
}

export class AssetWorkflow extends WorkflowEntrypoint<AutomationEnv, AssetWorkflowPayload> {
  async run(event: Readonly<WorkflowEvent<AssetWorkflowPayload>>, step: WorkflowStep) {
    configureJobLogging(this.env);
    if (!isAssetWorkflowPayload(event.payload)) {
      throw new TypeError("AssetWorkflow accepts only asset.workflow payloads");
    }
    const runner: AssetWorkflowStepRunner = {
      run: (name, config, runStep) =>
        Effect.tryPromise({
          catch: toAutomationError,
          try: () =>
            step.do(name, config, async () => {
              const exit = await runJobProgram(runStep(), Layer.empty);
              if (Exit.isSuccess(exit)) return exit.value;
              throw toAutomationError(Cause.squash(exit.cause));
            }),
        }),
    };
    const exit = await runJobProgram(
      runAssetProcessingSteps(
        runner,
        { ...this.env },
        createObjectStoreFromEnv(this.env),
        event.payload,
        event.instanceId,
      ),
      Layer.empty,
    );
    if (Exit.isSuccess(exit)) return exit.value;
    throw toAutomationError(Cause.squash(exit.cause));
  }
}

export { MediaProcessorContainer } from "./native-processor-container";
export { createAutomationHandler, runDirectProgram } from "./handler";

export class AutomationEntrypoint extends WorkerEntrypoint<AutomationEnv> {
  readonly #handler = createAutomationHandler();

  relayOutbox(): Promise<OutboxRelayResult> {
    return relayOutboxDirect(this.env);
  }

  requestCommentsSync(organizationId: string, distributionId: string | null): Promise<number> {
    return requestCommentsSyncDirect(this.env, organizationId, distributionId);
  }

  fetch(request: Request) {
    return this.#handler.fetch(request, this.env, this.ctx);
  }

  queue(batch: MessageBatch<unknown>) {
    return this.#handler.queue(batch, this.env, this.ctx);
  }

  scheduled(controller: ScheduledController) {
    return this.#handler.scheduled(controller, this.env, this.ctx);
  }
}

export default AutomationEntrypoint;
