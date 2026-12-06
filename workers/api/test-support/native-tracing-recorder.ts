import type { NativeSpan, NativeTraceAttributeValue, NativeTracing } from "@meltiply/observability";

interface RecordedNativeSpan {
  readonly attributes: Record<string, NativeTraceAttributeValue>;
  readonly name: string;
  status?: { code: "unset" | "ok" | "error"; message?: string };
}

export function createNativeTracingRecorder() {
  const spans: RecordedNativeSpan[] = [];
  let active: NativeSpan | undefined;
  let sequence = 0;
  const tracing: NativeTracing = {
    enterSpan(name, callback, ...args) {
      const span = tracing.startSpan(name);
      return callback(span, ...args);
    },
    getActiveSpan() {
      return active;
    },
    startSpan(name) {
      sequence += 1;
      const attributes: Record<string, NativeTraceAttributeValue> = {};
      const recorded: RecordedNativeSpan = { attributes, name };
      const suffix = sequence.toString(16).padStart(16, "0").slice(-16);
      const traceId = `f${sequence.toString(16)}`.padStart(32, "0").slice(-32);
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
          recorded.status = status;
          return span;
        },
        spanContext: () => ({ spanId: suffix, traceFlags: 1, traceId }),
        updateName: () => span,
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
