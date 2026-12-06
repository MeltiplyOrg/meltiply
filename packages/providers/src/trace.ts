import type { Platform } from "@meltiply/domain";
import {
  continueTraceContext,
  exportOtlpSpan,
  parseTraceparent,
  type StartedTraceContext,
} from "@meltiply/observability";

import type { ProviderHttpMethod } from "./http";
import type { ProviderRequestContext } from "./types";

interface ProviderHttpSpanInput {
  readonly context: ProviderRequestContext;
  readonly failed: boolean;
  readonly method: ProviderHttpMethod;
  readonly platform?: Platform;
  readonly startTimeMs: number;
  readonly statusCode?: number;
  readonly trace: StartedTraceContext | null;
  readonly url: URL;
}

export function providerHttpTrace(context: ProviderRequestContext): StartedTraceContext | null {
  return parseTraceparent(context.traceparent) ? continueTraceContext(context.traceparent) : null;
}

export function exportProviderHttpSpan(input: ProviderHttpSpanInput): Promise<void> {
  if (!input.trace || !input.context.environment) return Promise.resolve();
  return exportOtlpSpan(
    {
      ENVIRONMENT: input.context.environment,
      ...(input.context.otlpTracesEndpoint
        ? { OTLP_TRACES_ENDPOINT: input.context.otlpTracesEndpoint }
        : {}),
    },
    {
      attributes: {
        "http.request.method": input.method,
        ...(input.statusCode === undefined
          ? {}
          : { "http.response.status_code": input.statusCode }),
        "server.address": input.url.hostname,
        "server.port": input.url.port
          ? Number(input.url.port)
          : input.url.protocol === "https:"
            ? 443
            : 80,
        "url.path": input.url.pathname,
        ...(input.platform ? { "meltiply.provider": input.platform } : {}),
      },
      endTimeMs: Date.now(),
      kind: 3,
      name: `provider.http ${input.method}`,
      ...(input.trace.parentSpanId ? { parentSpanId: input.trace.parentSpanId } : {}),
      service: "provider",
      spanId: input.trace.spanId,
      startTimeMs: input.startTimeMs,
      status:
        input.failed || (input.statusCode !== undefined && input.statusCode >= 500)
          ? "error"
          : "ok",
      traceFlags: input.trace.traceFlags,
      traceId: input.trace.traceId,
    },
  );
}
