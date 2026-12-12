import {
  tracing,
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
