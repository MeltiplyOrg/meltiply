import { Effect, Layer, Predicate } from "effect";

import {
  effectLoggerLayer,
  effectTracerLayer,
  registerNativeTracing,
  resetNativeTracingForTests,
  type NativeSpan,
  type NativeTraceAttributeValue,
  type NativeTracing,
} from "../../packages/observability/src/index";

interface RecordedSpan {
  attributes: Record<string, NativeTraceAttributeValue>;
  end?: { code: "unset" | "ok" | "error"; message?: string };
  name: string;
  parentSpanId?: string;
  spanId: string;
  traceId: string;
}

function tracingHarness() {
  let active: NativeSpan | undefined;
  let sequence = 0;
  const spans: RecordedSpan[] = [];
  const tracing: NativeTracing = {
    enterSpan(name, callback, ...args) {
      return callback(tracing.startSpan(name), ...args);
    },
    getActiveSpan: () => active,
    startSpan(name) {
      sequence += 1;
      const spanId = sequence.toString(16).padStart(16, "0");
      const traceId = "16161".padStart(32, "0");
      const attributes: Record<string, NativeTraceAttributeValue> = {};
      const recorded: RecordedSpan = {
        attributes,
        name,
        ...(active ? { parentSpanId: active.spanContext().spanId } : {}),
        spanId,
        traceId,
      };
      const span: NativeSpan = {
        isTraced: true,
        addLink: () => span,
        end: () => undefined,
        recordException: () => undefined,
        setAttribute: (key, value) => {
          attributes[key] = value;
          return span;
        },
        setAttributes: (values) => {
          Object.assign(attributes, values);
          return span;
        },
        setStatus: (status) => {
          recorded.end = status;
          return span;
        },
        spanContext: () => ({ spanId, traceFlags: 1, traceId }),
        updateName: (next) => {
          recorded.name = next;
          return span;
        },
      };
      spans.push(recorded);
      return span;
    },
    withActiveSpan(span, callback, ...args) {
      const previous = active;
      active = span;
      try {
        return callback(...args);
      } finally {
        active = previous;
      }
    },
  };
  return { spans, tracing };
}

function failures(condition: boolean, message: string, output: string[]): void {
  if (!condition) output.push(message);
}

const harness = tracingHarness();
registerNativeTracing(harness.tracing);
const lines: string[] = [];
const originalInfo = console.info;
console.info = (line: string) => {
  lines.push(String(line));
};
try {
  const program = Effect.gen(function* () {
    yield* Effect.logInfo("child operation completed", {
      authorization: "Bearer verify-secret",
      outcome: "success",
    });
  }).pipe(
    Effect.withSpan("verify.child", {
      attributes: { authorization: "Bearer verify-secret", "meltiply.verification": "native" },
    }),
    Effect.withSpan("verify.parent"),
  );
  const layer = Layer.mergeAll(
    effectTracerLayer(),
    effectLoggerLayer({
      environment: "test",
      service: "verification",
      trace_id: "fallback-must-not-win",
      version: "verify",
    }),
  );
  await Effect.runPromise(Effect.provide(program, layer));
} finally {
  console.info = originalInfo;
  resetNativeTracingForTests();
}

const errors: string[] = [];
const parent = harness.spans.find((span) => span.name === "verify.parent");
const child = harness.spans.find((span) => span.name === "verify.child");
const parsedLine: unknown = lines.length > 0 ? JSON.parse(lines[0]) : undefined;
const line = Predicate.isObject(parsedLine)
  ? (parsedLine as { span_id?: unknown; trace_id?: unknown })
  : undefined;
failures(Boolean(parent), "parent span missing", errors);
failures(Boolean(child), "child span missing", errors);
if (parent && child) {
  failures(
    child.parentSpanId === parent.spanId,
    "child span is not a native child of parent",
    errors,
  );
  failures(child.traceId === parent.traceId, "child and parent trace IDs diverge", errors);
  failures(child.end?.code === "ok", "child span did not close successfully", errors);
  failures(
    line?.trace_id === child.traceId && line?.span_id === child.spanId,
    "structured log does not carry the active native trace and span IDs",
    errors,
  );
}
failures(
  !JSON.stringify(lines).includes("verify-secret"),
  "log sanitization leaked a secret",
  errors,
);
failures(
  !JSON.stringify(harness.spans).includes("verify-secret"),
  "span sanitization leaked a secret",
  errors,
);

if (errors.length > 0) {
  console.error(`verify:trace failed:\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log(
  "verify:trace passed: native hierarchy, sanitization, and log correlation are consistent",
);
