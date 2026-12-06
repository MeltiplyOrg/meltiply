import { Predicate } from "effect";

import { isSensitiveDiagnosticKey, sanitizeErrorText } from "./sanitize";

export type NativeTraceAttributeValue =
  | boolean
  | number
  | string
  | Array<boolean | null | undefined>
  | Array<number | null | undefined>
  | Array<string | null | undefined>;

export interface NativeTraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: number;
}

interface NativeSpanLink {
  readonly context: NativeTraceContext;
  readonly attributes?: Record<string, boolean | number | string | undefined>;
  readonly droppedAttributesCount?: number;
}

export type NativeSpanAttributes = Record<string, NativeTraceAttributeValue | undefined>;

export interface NativeSpan {
  readonly isTraced: boolean;
  spanContext(): NativeTraceContext;
  setAttribute(key: string, value: NativeTraceAttributeValue): void;
  setAttributes(attributes: Record<string, NativeTraceAttributeValue | undefined>): void;
  recordException(
    exception:
      | string
      | {
          code?: string | number;
          name?: string;
          message?: string;
          stack?: string;
        },
  ): void;
  updateName(name: string): void;
  setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): void;
  end(): void;
  addLink(link: NativeSpanLink): void;
}

export interface NativeTracing {
  enterSpan<T, A extends unknown[]>(
    name: string,
    callback: (span: NativeSpan, ...args: A) => T,
    ...args: A
  ): T;
  startSpan(name: string): NativeSpan;
  getActiveSpan(): NativeSpan | undefined;
  withActiveSpan<T, A extends unknown[]>(
    span: NativeSpan,
    callback: (...args: A) => T,
    ...args: A
  ): T;
}

let registeredTracing: NativeTracing | undefined;

export function registerNativeTracing(tracing: NativeTracing): void {
  registeredTracing = tracing;
}

export function nativeTracing(): NativeTracing | undefined {
  return registeredTracing;
}

export function resetNativeTracingForTests(): void {
  registeredTracing = undefined;
}

function isRealContext(context: NativeTraceContext | undefined): context is NativeTraceContext {
  return (
    context !== undefined &&
    /^[\da-f]{32}$/i.test(context.traceId) &&
    context.traceId !== "00000000000000000000000000000000" &&
    /^[\da-f]{16}$/i.test(context.spanId) &&
    context.spanId !== "0000000000000000"
  );
}

export function activeNativeTraceContext(): NativeTraceContext | undefined {
  const context = registeredTracing?.getActiveSpan()?.spanContext();
  return isRealContext(context) ? context : undefined;
}

export function traceparentFromNativeContext(context: NativeTraceContext): string {
  return `00-${context.traceId.toLowerCase()}-${context.spanId.toLowerCase()}-${context.traceFlags
    .toString(16)
    .padStart(2, "0")}`;
}

export function nativeTraceparent(span: NativeSpan): string {
  return traceparentFromNativeContext(span.spanContext());
}

export function parseTraceparentContext(
  traceparent: string | null | undefined,
): NativeTraceContext | undefined {
  const match = /^00-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/i.exec(traceparent?.trim() ?? "");
  if (!match) return undefined;
  const [, traceId, spanId, flags] = match;
  if (!traceId || !spanId || !flags) return undefined;
  const context = {
    traceId: traceId.toLowerCase(),
    spanId: spanId.toLowerCase(),
    traceFlags: Number.parseInt(flags, 16),
  };
  return isRealContext(context) ? context : undefined;
}

export function addNativeFollowsFromLink(
  span: Pick<NativeSpan, "addLink">,
  traceparent: string | null | undefined,
): void {
  const upstream = parseTraceparentContext(traceparent);
  if (!upstream) return;
  span.addLink({
    attributes: { "link.type": "follows-from" },
    context: upstream,
  });
}

function nativeAttributeValue(value: NativeTraceAttributeValue): NativeTraceAttributeValue {
  if (Predicate.isString(value)) return sanitizeErrorText(value, 2_048);
  if (Predicate.isBoolean(value) || Predicate.isNumber(value)) return value;
  return sanitizeErrorText(JSON.stringify(value) ?? "[unserializable]", 2_048);
}

function setNativeSpanAttributes(span: NativeSpan, attributes: NativeSpanAttributes): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      span.setAttribute(
        key,
        isSensitiveDiagnosticKey(key) ? "[REDACTED]" : nativeAttributeValue(value),
      );
    }
  }
}

function applyNativeError(span: NativeSpan, cause: unknown): void {
  const message =
    cause instanceof Error ? sanitizeErrorText(cause.message, 256) : "operation failed";
  span.setStatus({ code: "error", message });
  span.recordException(
    cause instanceof Error
      ? {
          name: sanitizeErrorText(cause.name, 128),
          message: sanitizeErrorText(cause.message, 512),
          ...(cause.stack ? { stack: sanitizeErrorText(cause.stack, 4_096) } : {}),
        }
      : sanitizeErrorText(String(cause), 512),
  );
}

export function withNativeSpan<T>(
  name: string,
  attributes: NativeSpanAttributes,
  operation: (span: NativeSpan) => T,
): T {
  const tracing = registeredTracing;
  if (!tracing) {
    return operation({
      isTraced: false,
      spanContext: () => ({ traceId: "", spanId: "", traceFlags: 0 }),
      setAttribute: () => undefined,
      setAttributes: () => undefined,
      recordException: () => undefined,
      updateName: () => undefined,
      setStatus: () => undefined,
      end: () => undefined,
      addLink: () => undefined,
    });
  }
  return tracing.enterSpan(name, (span) => {
    setNativeSpanAttributes(span, attributes);
    try {
      return operation(span);
    } catch (error) {
      applyNativeError(span, error);
      throw error;
    }
  });
}
