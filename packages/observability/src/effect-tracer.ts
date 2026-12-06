import { Cause, Exit, Layer, Predicate, Tracer } from "effect";
import type { Context, Option } from "effect";

import type { NativeSpan, NativeTracing } from "./native-tracing";
import { nativeTracing } from "./native-tracing";
import { isSensitiveDiagnosticKey, sanitizeErrorText } from "./sanitize";

const evaluateEffect = "~effect/Effect/evaluate" as const;

type SpanConstructorOptions = {
  readonly name: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly annotations: Context.Context<never>;
  readonly links: Array<Tracer.SpanLink>;
  readonly startTime: bigint;
  readonly kind: Tracer.SpanKind;
  readonly sampled: boolean;
};

function traceAttributeValue<T>(value: T): boolean | number | string | undefined {
  if (Predicate.isBoolean(value) || Predicate.isNumber(value) || Predicate.isString(value))
    return value;
  if (value === null || value === undefined) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

class NativeBackedEffectSpan implements Tracer.Span {
  readonly _tag = "Span";
  readonly name: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly annotations: Context.Context<never>;
  readonly links: Array<Tracer.SpanLink>;
  readonly kind: Tracer.SpanKind;
  readonly sampled: boolean;
  readonly native: NativeSpan;
  status: Tracer.SpanStatus;
  _attributes: Map<string, unknown> | undefined;

  constructor(options: SpanConstructorOptions, native: NativeSpan) {
    this.name = options.name;
    this.parent = options.parent;
    this.annotations = options.annotations;
    this.links = options.links;
    this.kind = options.kind;
    this.sampled = options.sampled;
    this.native = native;
    this.status = { _tag: "Started", startTime: options.startTime };
    for (const link of options.links) {
      if (link.span._tag !== "ExternalSpan") continue;
      const attributes: Record<string, boolean | number | string | undefined> = {};
      for (const [key, value] of Object.entries(link.attributes)) {
        attributes[key] = isSensitiveDiagnosticKey(key) ? "[REDACTED]" : traceAttributeValue(value);
      }
      native.addLink({
        context: {
          traceId: link.span.traceId,
          spanId: link.span.spanId,
          traceFlags: link.span.sampled ? 1 : 0,
        },
        attributes,
      });
    }
  }

  get traceId(): string {
    return this.native.spanContext().traceId.toLowerCase();
  }

  get spanId(): string {
    return this.native.spanContext().spanId.toLowerCase();
  }

  get attributes(): Map<string, unknown> {
    return (this._attributes ??= new Map());
  }

  end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    if (this.status._tag === "Ended") return;
    this.status = { _tag: "Ended", startTime: this.status.startTime, endTime, exit };
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      const errors = Cause.prettyErrors(exit.cause, { includeCauseInStack: true });
      const first = errors[0];
      this.native.setStatus({
        code: "error",
        ...(first ? { message: sanitizeErrorText(first.message, 256) } : {}),
      });
      if (first) {
        this.native.recordException({
          name: sanitizeErrorText(first.name, 128),
          message: sanitizeErrorText(first.message, 512),
          ...(first.stack ? { stack: sanitizeErrorText(first.stack, 4_096) } : {}),
        });
      }
    } else {
      this.native.setStatus({ code: "ok" });
    }
    this.native.end();
  }

  readonly attribute: Tracer.Span["attribute"] = (key, value) => {
    if (this.status._tag === "Ended") return;
    this.attributes.set(key, value);
    const nativeValue = isSensitiveDiagnosticKey(key) ? "[REDACTED]" : traceAttributeValue(value);
    if (nativeValue !== undefined) this.native.setAttribute(key, nativeValue);
  };

  event(): void {}

  addLinks(links: ReadonlyArray<Tracer.SpanLink>): void {
    if (this.status._tag === "Ended") return;
    this.links.push(...links);
  }
}

function cloudflareEffectTracer(tracing: NativeTracing): Tracer.Tracer {
  return Tracer.make({
    span(options) {
      return new NativeBackedEffectSpan(options, tracing.startSpan(options.name));
    },
    context(primitive, fiber) {
      const span = fiber.cache.span;
      if (span instanceof NativeBackedEffectSpan) {
        return tracing.withActiveSpan(span.native, () => primitive[evaluateEffect](fiber));
      }
      return primitive[evaluateEffect](fiber);
    },
  });
}

/** Installs Effect spans as child spans of Cloudflare's native invocation span. */
export function effectTracerLayer(context?: {
  readonly tracing?: NativeTracing;
}): Layer.Layer<never> {
  const tracing = context?.tracing ?? nativeTracing();
  return Layer.succeed(
    Tracer.Tracer,
    tracing === undefined ? Tracer.nativeTracer : cloudflareEffectTracer(tracing),
  );
}
