import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { AutomationEnv } from "../src/env";
import type { ReplyWorkflowPayload } from "../src/messages";
import { replyWorkflowEffect } from "../src/reply-workflow";
import { replyWorkflowStepName, withWaitUntilLifetime } from "../src/reply-workflow-runtime";
import type { replyWorkflowStepConfig } from "../src/reply-workflow-runtime";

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
    type StepOptions = {
      readonly name: string;
      readonly retries: typeof replyWorkflowStepConfig.retries;
      readonly timeout: typeof replyWorkflowStepConfig.timeout;
    };
    const stepOptions: StepOptions[] = [];
    const step = {
      do: (options: StepOptions) => {
        stepOptions.push({
          name: options.name,
          retries: options.retries,
          timeout: options.timeout,
        });
        return Effect.succeed({ outcome: "processed" });
      },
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
    expect(stepOptions).toHaveLength(1);
    expect(stepOptions[0]).toEqual({
      name: replyWorkflowStepName,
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
    expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain("reply.workflow payloads");
  });

  it("awaits work registered on the durable step lifetime before returning", async () => {
    const events: string[] = [];
    const result = await withWaitUntilLifetime((executionCtx) => {
      executionCtx.waitUntil(
        new Promise<void>((resolve) => {
          setTimeout(() => {
            events.push("registered");
            resolve();
          }, 0);
        }),
      );
      events.push("returning");
      return Promise.resolve("done");
    });
    expect(result).toBe("done");
    expect(events).toEqual(["returning", "registered"]);
  });

  it("awaits registered diagnostics before propagating a durable step failure", async () => {
    const events: string[] = [];
    const failure = new TypeError("provider write failed");
    await expect(
      withWaitUntilLifetime((executionCtx) => {
        executionCtx.waitUntil(
          new Promise<void>((resolve) => {
            setTimeout(() => {
              events.push("diagnostic");
              resolve();
            }, 0);
          }),
        );
        events.push("throwing");
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(events).toEqual(["throwing", "diagnostic"]);
  });
});
