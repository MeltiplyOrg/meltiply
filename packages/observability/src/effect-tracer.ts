import { Exit, Layer, Option, Tracer } from "effect";

import { isLocalOrTestEnvironment, type LogContext } from "./log";
import { exportOtlpSpan, type OtlpSpanInput } from "./otlp";

export interface EffectTracerOptions {
  readonly exporter?: (
    env: { ENVIRONMENT: string; OTLP_TRACES_ENDPOINT?: string },
    span: OtlpSpanInput,
  ) => Promise<void>;
  readonly onExportPromise?: (promise: Promise<void>) => void;
  readonly otlpTracesEndpoint?: string;
  readonly parentSpanId?: string;
  readonly traceFlags?: string;
}

/**
 * Provides a tracer that exports each completed sampled span (default: `exportOtlpSpan`, which only
 * runs in local/test) and makes the request's trace and request ID the parent span. Export promises
 * go to `onExportPromise` so the Worker can `waitUntil` them.
 */
export function effectTracerLayer(
  context: LogContext,
  options: EffectTracerOptions = {},
): Layer.Layer<never> {
  const exporter = options.exporter ?? exportOtlpSpan;
  const exports = options.exporter !== undefined || isLocalOrTestEnvironment(context.environment);
  const tracer = Tracer.make({
    span(spanOptions) {
      const span = new Tracer.NativeSpan(spanOptions);
      if (!exports) return span;
      const end = span.end.bind(span);
      span.end = (endTime: bigint, exit: Exit.Exit<unknown, unknown>) => {
        end(endTime, exit);
        if (span.sampled === false) return;
        const promise = exporter(
          {
            ENVIRONMENT: context.environment,
            ...(options.otlpTracesEndpoint
              ? { OTLP_TRACES_ENDPOINT: options.otlpTracesEndpoint }
              : {}),
          },
          {
            attributes: Object.fromEntries(span.attributes),
            endTimeMs: Number(endTime / 1_000_000n),
            name: spanOptions.name,
            parentSpanId: Option.isSome(spanOptions.parent)
              ? spanOptions.parent.value.spanId
              : undefined,
            service: context.service,
            spanId: span.spanId,
            startTimeMs: Number(spanOptions.startTime / 1_000_000n),
            status: Exit.isFailure(exit) ? "error" : "ok",
            ...(options.traceFlags ? { traceFlags: options.traceFlags } : {}),
            traceId: span.traceId,
          },
        ).catch(() => undefined);
        options.onExportPromise?.(promise);
      };
      return span;
    },
  });
  const parent = Tracer.externalSpan({
    spanId: options.parentSpanId ?? context.request_id ?? "root-span",
    traceId: context.trace_id,
  });
  return Layer.mergeAll(
    Layer.succeed(Tracer.Tracer, tracer),
    Layer.succeed(Tracer.ParentSpan, parent),
  );
}
