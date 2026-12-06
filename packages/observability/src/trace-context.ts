const traceparentPattern = /^00-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/i;
const zeroTraceId = "00000000000000000000000000000000";
const zeroSpanId = "0000000000000000";

export interface TraceparentContext {
  readonly spanId: string;
  readonly traceFlags: string;
  readonly traceId: string;
}

export function parseTraceparent(value: string | null | undefined): TraceparentContext | null {
  const match = traceparentPattern.exec(value?.trim() ?? "");
  if (!match) return null;
  const [, traceId, spanId, traceFlags] = match;
  if (!traceId || !spanId || !traceFlags || traceId === zeroTraceId || spanId === zeroSpanId) {
    return null;
  }
  return {
    spanId: spanId.toLowerCase(),
    traceFlags: traceFlags.toLowerCase(),
    traceId: traceId.toLowerCase(),
  };
}

export function formatTraceparent(context: TraceparentContext): string {
  return `00-${context.traceId}-${context.spanId}-${context.traceFlags}`;
}
