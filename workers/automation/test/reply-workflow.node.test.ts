import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Exit } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AutomationEnv } from "../src/env";
import type { ReplyWorkflowPayload } from "../src/messages";
import { replyWorkflowEffect } from "../src/reply-workflow";
import { replyWorkflowStepConfig, replyWorkflowStepName } from "../src/reply-workflow-runtime";

const payload: ReplyWorkflowPayload = {
  comment_id: "00000000-0000-4000-8000-000000000001",
  event_id: "00000000-0000-4000-8000-000000000102",
  organization_id: "00000000-0000-4000-8000-000000000201",
  type: "reply.workflow",
  version: 1,
};

const env: AutomationEnv = {
  ENVIRONMENT: "test",
  VERSION: "1",
};

const workflowEvent = {
  instanceId: `reply-${payload.event_id}`,
  payload,
  timestamp: new Date("2026-01-01T00:00:00Z"),
  workflowName: "meltiply-reply-test",
};

describe("replyWorkflowEffect", () => {
  it("keeps the durable step name and retry policy stable for in-flight instances", async () => {
    const stepDo = vi.fn((_options: unknown) => Effect.succeed({ outcome: "processed" }));
    const step = {
      do: stepDo,
      sleep: () => Effect.void,
      sleepUntil: () => Effect.void,
      waitForEvent: () => Effect.die(new TypeError("unused")),
    };
    const result = await Effect.runPromise(
      replyWorkflowEffect(env).pipe(
        Effect.provideService(Cloudflare.Workflows.WorkflowEvent, workflowEvent),
        Effect.provideService(Cloudflare.Workflows.WorkflowStep, step as never),
      ),
    );

    expect(result).toEqual({ outcome: "processed" });
    expect(stepDo).toHaveBeenCalledWith(
      expect.objectContaining({
        name: replyWorkflowStepName,
        retries: replyWorkflowStepConfig.retries,
        timeout: replyWorkflowStepConfig.timeout,
      }),
    );
    expect(stepDo.mock.calls[0]?.[0] as object).toMatchObject({
      name: "deliver or reconcile provider reply",
      retries: { backoff: "exponential", delay: "15 seconds", limit: 10 },
      timeout: "5 minutes",
    });
  });

  it("rejects non-reply payloads before creating durable work", async () => {
    const exit = await Effect.runPromiseExit(
      replyWorkflowEffect(env).pipe(
        Effect.provideService(Cloudflare.Workflows.WorkflowEvent, {
          ...workflowEvent,
          payload: { type: "other" },
        }),
        Effect.provideService(Cloudflare.Workflows.WorkflowStep, {
          do: () => Effect.succeed(undefined),
          sleep: () => Effect.void,
          sleepUntil: () => Effect.void,
          waitForEvent: () =>
            Effect.succeed({ payload: undefined, timestamp: new Date(), type: "x" }),
        } as never),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) expect(String(exit.cause)).toContain("reply.workflow payloads");
  });
});
