import { isOtlpExportEnvironment } from "./log";
import { otlpTracePayload, type OtlpSpanInput } from "./otlp-payload";

export type { OtlpSpanInput } from "./otlp-payload";

/**
 * Best-effort OTLP/HTTP export of one span to the local Tempo receiver; a no-op outside the
 * `local` and `test` environments. Attributes are sanitized like log context.
 */
export interface OtlpExportEnvironment {
  readonly ENVIRONMENT: string;
  readonly OTLP_TRACES_ENDPOINT?: string;
}

const defaultTracesEndpoint = "http://127.0.0.1:4318/v1/traces";

function otlpTracesEndpoint(env: OtlpExportEnvironment): string {
  const configured = env.OTLP_TRACES_ENDPOINT?.trim();
  return configured || defaultTracesEndpoint;
}

export async function exportOtlpSpan(
  env: OtlpExportEnvironment,
  span: OtlpSpanInput,
): Promise<void> {
  if (!isOtlpExportEnvironment(env.ENVIRONMENT)) return;

  await fetch(otlpTracesEndpoint(env), {
    body: JSON.stringify(otlpTracePayload(env.ENVIRONMENT, span)),
    headers: { "Content-Type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(150),
  }).catch(() => undefined);
}
