import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

import type { AutomationEnv } from "./env";
import { classifyJobError } from "./effect/index";
import { isReplyWorkflowPayload } from "./messages";
import {
  replyWorkflowStepConfig,
  replyWorkflowStepName,
  runReplyWorkflowStepWithLifetime,
} from "./reply-workflow-runtime";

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
        catch: classifyJobError,
        try: () =>
          runReplyWorkflowStepWithLifetime({ instanceId: event.instanceId, payload }, { ...env }),
      }),
      replyWorkflowStepConfig,
    );
  });
}
