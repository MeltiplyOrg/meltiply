import { Data, Effect, Layer, Predicate } from "effect";

import { relayTraceparentForVerification } from "../../workers/automation/test-support/trace-relay";

import {
  addNativeFollowsFromLink,
  effectLoggerLayer,
  effectTracerLayer,
  nativeTraceparent,
  registerNativeTracing,
  resetNativeTracingForTests,
  withNativeSpan,
  type NativeSpan,
  type NativeTraceAttributeValue,
  type NativeTracing,
} from "../../packages/observability/src/index";

type RecordedNativeException = Parameters<NativeSpan["recordException"]>[0];

interface RecordedSpan {
  attributes: Record<string, NativeTraceAttributeValue>;
  exceptions: RecordedNativeException[];
  links: Array<{
    attributes?: Record<string, boolean | number | string | undefined>;
    context: { spanId: string; traceFlags: number; traceId: string };
  }>;
  end?: { code: "unset" | "ok" | "error"; message?: string };
  name: string;
  parentSpanId?: string;
  spanId: string;
  traceId: string;
}

function tracingHarness() {
  let active: NativeSpan | undefined;
  let invocationTraceId = "0".repeat(32);
  let sequence = 0;
  const spans: RecordedSpan[] = [];
  const tracing: NativeTracing = {
    enterSpan(name, callback, ...args) {
      const span = tracing.startSpan(name);
      const previous = active;
      active = span;
      try {
        return callback(span, ...args);
      } finally {
        active = previous;
      }
    },
    getActiveSpan: () => active,
    startSpan(name) {
      sequence += 1;
      const spanId = sequence.toString(16).padStart(16, "0");
      const parentContext = active?.spanContext();
      const traceId = parentContext?.traceId ?? invocationTraceId;
      const attributes: Record<string, NativeTraceAttributeValue> = {};
      const recorded: RecordedSpan = {
        attributes,
        exceptions: [],
        links: [],
        name,
        ...(parentContext ? { parentSpanId: parentContext.spanId } : {}),
        spanId,
        traceId,
      };
      const span: NativeSpan = {
        isTraced: true,
        addLink: (link) => {
          recorded.links.push(link);
        },
        end: () => undefined,
        recordException: (exception) => {
          recorded.exceptions.push(exception);
        },
        setAttribute: (key, value) => {
          attributes[key] = value;
        },
        setAttributes: (values) => {
          Object.assign(attributes, values);
        },
        setStatus: (status) => {
          recorded.end = status;
        },
        spanContext: () => ({ spanId, traceFlags: 1, traceId }),
        updateName: (next) => {
          recorded.name = next;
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
  return {
    setInvocationTraceId(traceId: string) {
      invocationTraceId = traceId;
    },
    spans,
    tracing,
  };
}

function failures(condition: boolean, message: string, output: string[]): void {
  if (!condition) output.push(message);
}

class CredentialFailure extends Data.TaggedError("CredentialFailure")<{
  readonly message: string;
}> {}

const inboundTraceparent = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
const invocationTraceIds = {
  api: "1".repeat(32),
  queue: "3".repeat(32),
  relay: "2".repeat(32),
  workflow: "4".repeat(32),
};
const harness = tracingHarness();
registerNativeTracing(harness.tracing);
const lines: string[] = [];
const originalInfo = console.info;
console.info = (line: string) => {
  lines.push(String(line));
};
const secret =
  "access_token=verify-secret Authorization: Bearer verify-bearer https://example.test/signed?X-Amz-Signature=verify-signature";
try {
  harness.setInvocationTraceId(invocationTraceIds.api);
  const carriers: Record<string, string> = {};
  withNativeSpan("api.server", { authorization: secret }, (span) => {
    addNativeFollowsFromLink(span, inboundTraceparent);
    carriers.api = nativeTraceparent(span);
  });

  harness.setInvocationTraceId(invocationTraceIds.relay);
  const apiCarrier = carriers.api;
  if (!apiCarrier) throw new Error("API carrier was not recorded");
  const relayCarrier = await relayTraceparentForVerification(apiCarrier);
  if (!relayCarrier) throw new Error("production relay did not propagate a traceparent");
  carriers.queue = relayCarrier;

  harness.setInvocationTraceId(invocationTraceIds.queue);
  withNativeSpan("queue.distribution", {}, (span) => {
    addNativeFollowsFromLink(span, carriers.queue);
    carriers.workflow = nativeTraceparent(span);
  });

  harness.setInvocationTraceId(invocationTraceIds.workflow);
  withNativeSpan("reply.workflow", {}, (span) => {
    addNativeFollowsFromLink(span, carriers.workflow);
  });

  harness.setInvocationTraceId(invocationTraceIds.api);
  const program = Effect.gen(function* () {
    yield* Effect.logInfo("child operation completed", {
      authorization: secret,
      outcome: "success",
    });
  }).pipe(
    Effect.withSpan("verify.child", {
      attributes: { authorization: secret, "meltiply.verification": "native" },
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
  await Effect.runPromiseExit(
    Effect.provide(
      Effect.fail(new CredentialFailure({ message: secret })).pipe(
        Effect.withSpan("verify.exception"),
      ),
      effectTracerLayer(),
    ),
  );
} finally {
  console.info = originalInfo;
  resetNativeTracingForTests();
}

const errors: string[] = [];
const byName = (name: string) => harness.spans.find((span) => span.name === name);
const api = byName("api.server");
const relay = byName("outbox.relay");
const queue = byName("queue.distribution");
const workflow = byName("reply.workflow");
const parent = byName("verify.parent");
const child = byName("verify.child");
const exception = byName("verify.exception");
const parsedLine: unknown = lines.length > 0 ? JSON.parse(lines[0]) : undefined;
const line = Predicate.isObject(parsedLine)
  ? (parsedLine as { span_id?: unknown; trace_id?: unknown })
  : undefined;

failures(Boolean(api && relay && queue && workflow), "cross-invocation span missing", errors);
if (api && relay && queue && workflow) {
  const traceIds = [api.traceId, relay.traceId, queue.traceId, workflow.traceId];
  failures(
    new Set(traceIds).size === 4,
    "invocation-local native trace IDs are not distinct in the model",
    errors,
  );
  failures(
    api.links[0]?.context.traceId === "a".repeat(32) &&
      api.links[0]?.context.spanId === "b".repeat(16) &&
      api.links[0]?.attributes?.["link.type"] === "follows-from",
    "API ingress does not link the inbound traceparent as follows-from",
    errors,
  );
  const chain: Array<[RecordedSpan, RecordedSpan]> = [
    [relay, api],
    [queue, relay],
    [workflow, queue],
  ];
  for (const [downstream, upstream] of chain) {
    const link = downstream.links[0];
    failures(
      link?.context.traceId === upstream.traceId &&
        link.context.spanId === upstream.spanId &&
        link.attributes?.["link.type"] === "follows-from",
      `${downstream.name} does not follows-from the exact upstream native span`,
      errors,
    );
  }
}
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
const serializedSpans = JSON.stringify(harness.spans);
failures(
  !JSON.stringify(lines).includes("verify-secret"),
  "log sanitization leaked a secret",
  errors,
);
failures(!serializedSpans.includes("verify-secret"), "span attribute leaked a secret", errors);
failures(
  !serializedSpans.includes("verify-bearer"),
  "span exception leaked a bearer secret",
  errors,
);
failures(
  !serializedSpans.includes("verify-signature"),
  "span exception leaked a signed URL",
  errors,
);
failures(
  exception !== undefined && exception.exceptions.length > 0,
  "Effect failure was not recorded as a native span exception",
  errors,
);
failures(
  serializedSpans.includes("access_token=[REDACTED]") || serializedSpans.includes("[REDACTED]"),
  "recorded exception payload is not redacted",
  errors,
);

if (errors.length > 0) {
  console.error(`verify:trace failed:\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log(
  "verify:trace passed: native hierarchy, follows-from links, log correlation, and redaction are consistent",
);
