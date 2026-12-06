import { Data, Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { effectTracerLayer } from "../src/effect-tracer";
import {
  registerNativeTracing,
  resetNativeTracingForTests,
  withNativeSpan,
  type NativeSpan,
  type NativeTracing,
} from "../src/native-tracing";

type RecordedException =
  | string
  | {
      code?: string | number;
      name?: string;
      message?: string;
      stack?: string;
    };

interface RecordedSpan {
  exceptions: RecordedException[];
  statuses: Array<{ code: "unset" | "ok" | "error"; message?: string }>;
}

function recorder() {
  const spans: RecordedSpan[] = [];
  const tracing: NativeTracing = {
    enterSpan(name, callback, ...args) {
      return callback(tracing.startSpan(name), ...args);
    },
    getActiveSpan: () => undefined,
    startSpan() {
      const recorded: RecordedSpan = { exceptions: [], statuses: [] };
      const span: NativeSpan = {
        isTraced: true,
        addLink: () => span,
        end: () => undefined,
        recordException: (exception) => {
          recorded.exceptions.push(exception);
        },
        setAttribute: () => undefined,
        setAttributes: () => undefined,
        setStatus: (status) => {
          recorded.statuses.push(status);
        },
        spanContext: () => ({ spanId: "1".repeat(16), traceFlags: 1, traceId: "1".repeat(32) }),
        updateName: () => undefined,
      };
      spans.push(recorded);
      return span;
    },
    withActiveSpan(_span, callback, ...args) {
      return callback(...args);
    },
  };
  return { spans, tracing };
}

class CredentialFailure extends Data.TaggedError("CredentialFailure")<{
  readonly message: string;
}> {}

const credentialText =
  "provider failed access_token=token-secret Authorization: Bearer bearer-secret https://example.test/upload?X-Amz-Signature=signed-secret";

function expectRedacted(span: RecordedSpan | undefined): void {
  expect(span).toBeDefined();
  const serialized = JSON.stringify(span);
  expect(serialized).not.toContain("token-secret");
  expect(serialized).not.toContain("bearer-secret");
  expect(serialized).not.toContain("signed-secret");
  expect(serialized).toContain("access_token=[REDACTED]");
  expect(serialized).toContain("?[REDACTED]");
}

describe("native span exception sanitization", () => {
  it("redacts credentials in withNativeSpan status and exception payloads", () => {
    const native = recorder();
    registerNativeTracing(native.tracing);
    try {
      expect(() =>
        withNativeSpan("test.failure", {}, () => {
          throw new Error(credentialText);
        }),
      ).toThrow("provider failed");
    } finally {
      resetNativeTracingForTests();
    }

    expectRedacted(native.spans[0]);
  });

  it("redacts credentials in Effect span status and exception payloads", async () => {
    const native = recorder();
    registerNativeTracing(native.tracing);
    try {
      const program = Effect.fail(new CredentialFailure({ message: credentialText })).pipe(
        Effect.withSpan("test.effect.failure"),
      );
      await Effect.runPromiseExit(Effect.provide(program, effectTracerLayer()));
    } finally {
      resetNativeTracingForTests();
    }

    expectRedacted(native.spans[0]);
  });
});
