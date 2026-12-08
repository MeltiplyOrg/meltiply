import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

import type { AutomationEnv } from "./env";
import { isReplyWorkflowPayload } from "./messages";
import {
  replyWorkflowStepConfig,
  replyWorkflowStepName,
  runReplyWorkflowStep,
} from "./reply-workflow-runtime";

const workflowFailure = (cause: unknown) =>
  cause instanceof Error
    ? cause
    : new Error(typeof cause === "string" ? cause : "reply workflow failed");

export function replyWorkflowEffect(env: AutomationEnv) {
  return Effect.gen(function* () {
    const event = yield* Cloudflare.Workflows.WorkflowEvent;
    const payload: unknown = event.payload;
    if (!isReplyWorkflowPayload(payload)) {
      return yield* Effect.die(new TypeError("ReplyWorkflow accepts only reply.workflow payloads"));
    }
    return yield* Cloudflare.Workflows.task(
      replyWorkflowStepName,
      Effect.tryPromise({
        catch: workflowFailure,
        try: () =>
          runReplyWorkflowStep({ instanceId: event.instanceId, payload }, { ...env }, undefined),
      }),
      replyWorkflowStepConfig,
    );
  });
}
