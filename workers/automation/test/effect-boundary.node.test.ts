import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  AmbiguousJobError,
  classifyJobError,
  exitToJobOutcome,
  jobScope,
  queueBackoffDelaySeconds,
  RetryableJobError,
  runJobProgram,
  TerminalJobError,
} from "../src/effect/index";
import { unwrapJobError } from "../src/effect/job-errors";

function scope() {
  return jobScope(
    { ENVIRONMENT: "test", VERSION: "1" },
    { jobId: "job-1", source: "queue", traceId: "trace-1" },
  );
}

describe("automation Effect boundary mapping", () => {
  it("maps success to processed", async () => {
    const exit = await runJobProgram(Effect.succeed("ok"), scope().runtimeLayer);
    expect(exitToJobOutcome(exit)).toEqual({ outcome: "processed" });
  });

  it("maps retryable failures to retry with the queue backoff code", async () => {
    const exit = await runJobProgram(
      Effect.fail(new RetryableJobError({ message: "boom" })),
      scope().runtimeLayer,
    );
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("retry");
    expect(mapped.diagnostic?.error_code).toEqual("queue_job_failed");
  });

  it("preserves the original throw's error type in retry diagnostics", async () => {
    const exit = await runJobProgram(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => Promise.reject(new Error("transient failure")),
      }),
      scope().runtimeLayer,
    );
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("retry");
    expect(mapped.diagnostic?.error).toMatchObject({ name: "Error" });
  });

  it("keeps a named operational error through classification and unwrap", () => {
    const operational = Object.assign(new Error("job is already being processed"), {
      name: "OperationalConflictError",
    });
    const classified = classifyJobError(operational);
    expect(classified).toBeInstanceOf(RetryableJobError);
    expect(classified).toMatchObject({ cause: "OperationalConflictError" });
    const unwrapped = unwrapJobError(classified);
    expect(unwrapped).toBeInstanceOf(Error);
    expect(unwrapped.name).toEqual("OperationalConflictError");
  });

  it("emits the original named operational error in retry diagnostics", async () => {
    const operational = Object.assign(new Error("job is already being processed"), {
      name: "OperationalConflictError",
    });
    const exit = await runJobProgram(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => Promise.reject(operational),
      }),
      scope().runtimeLayer,
    );
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("retry");
    expect(mapped.diagnostic?.error_code).toEqual("queue_job_failed");
    expect(mapped.diagnostic?.error).toMatchObject({ name: "OperationalConflictError" });
  });

  it("maps terminal failures to rejected for ack-and-surface handling", async () => {
    const exit = await runJobProgram(
      Effect.fail(
        new TerminalJobError({
          cause: "TypeError",
          code: "unknown_message_type",
          message: "unsupported queue message",
        }),
      ),
      scope().runtimeLayer,
    );
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("rejected");
    expect(mapped.diagnostic?.error_code).toEqual("unknown_message_type");
  });

  it("never maps ambiguous provider outcomes to automatic retry", async () => {
    const exit = await runJobProgram(
      Effect.fail(
        new AmbiguousJobError({
          code: "provider_call_failed",
          message: "side effect may have committed",
        }),
      ),
      scope().runtimeLayer,
    );
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("ambiguous");
  });

  it("classifies ambiguous provider throws as ambiguous, not retryable", () => {
    const thrown = Object.assign(new Error("timeout during publish"), {
      failure: { classification: "ambiguous", code: "provider_timeout" },
    });
    expect(classifyJobError(thrown)).toBeInstanceOf(AmbiguousJobError);
  });

  it("maps unexpected defects to retry", async () => {
    const exit = await runJobProgram(
      Effect.die(new Error("unexpected defect")),
      scope().runtimeLayer,
    );
    expect(exitToJobOutcome(exit).outcome).toEqual("retry");
  });

  it("retries pure interruption with a cancellation diagnostic", async () => {
    const exit = await runJobProgram(Effect.interrupt, scope().runtimeLayer);
    const mapped = exitToJobOutcome(exit);
    expect(mapped.outcome).toEqual("retry");
    expect(mapped.diagnostic?.error_code).toEqual("queue_job_interrupted");
    expect(mapped.diagnostic?.error).toMatchObject({ name: "Error" });
  });

  it.each([
    { attempt: 0, min: 4, max: 5 },
    { attempt: 1, min: 8, max: 10 },
    { attempt: 2, min: 15, max: 20 },
  ])(
    "keeps queue backoff between $min and $max seconds (quarter jitter on a 5s base) for attempt $attempt",
    ({ attempt, min, max }) => {
      const delay = queueBackoffDelaySeconds(attempt);
      expect(delay).toBeGreaterThanOrEqual(min);
      expect(delay).toBeLessThanOrEqual(max);
    },
  );

  it("clamps queue backoff at the 3600 second cap", () => {
    expect(queueBackoffDelaySeconds(100)).toBe(3_600);
  });
});
