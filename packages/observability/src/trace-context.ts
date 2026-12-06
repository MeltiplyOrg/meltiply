const traceparentPattern = /^00-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/i;
const zeroTraceId = "00000000000000000000000000000000";
const zeroSpanId = "0000000000000000";

export interface TraceparentContext {
  readonly spanId: string;
  readonly traceFlags: string;
  readonly traceId: string;
}

export interface StartedTraceContext extends TraceparentContext {
  readonly parentSpanId?: string;
}

function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return [...values].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export function createW3cTraceId(): string {
  for (;;) {
    const traceId = randomHex(16);
    if (traceId !== zeroTraceId) return traceId;
  }
}

export function createSpanId(): string {
  for (;;) {
    const spanId = randomHex(8);
    if (spanId !== zeroSpanId) return spanId;
  }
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

export function startTraceContext(traceparent?: string | null): StartedTraceContext {
  const parent = parseTraceparent(traceparent);
  return {
    ...(parent ? { parentSpanId: parent.spanId } : {}),
    spanId: createSpanId(),
    traceFlags: parent?.traceFlags ?? "01",
    traceId: parent?.traceId ?? createW3cTraceId(),
  };
}

export function continueTraceContext(
  traceparent: string | null | undefined,
  spanId = createSpanId(),
): StartedTraceContext {
  const parent = parseTraceparent(traceparent);
  return {
    ...(parent ? { parentSpanId: parent.spanId } : {}),
    spanId,
    traceFlags: parent?.traceFlags ?? "01",
    traceId: parent?.traceId ?? createW3cTraceId(),
  };
}
