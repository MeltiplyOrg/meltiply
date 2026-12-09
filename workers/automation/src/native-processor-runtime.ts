import { Predicate } from "effect";

import {
  PROCESSOR_CONTAINER_TIMEOUT_MS,
  PROCESSOR_ENGINE_PORT,
  PROCESSOR_INACTIVITY_TIMEOUT_MS,
  PROCESSOR_READY_TIMEOUT_MS,
  PROCESSOR_TOKEN_KEY,
  validateJob,
  type MediaProcessorRpcOutcome,
  type NativeProcessorFailure,
  type NativeProcessorJob,
  type NativeProcessorSuccess,
} from "./native-processor";

function isNativeProcessorFailure(value: unknown): value is NativeProcessorFailure {
  return (
    Predicate.isObject(value) &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string" &&
    "retryable" in value &&
    typeof value.retryable === "boolean"
  );
}

function isNativeProcessorSuccess(value: unknown): value is NativeProcessorSuccess {
  return (
    Predicate.isObject(value) &&
    "status" in value &&
    value.status === "succeeded" &&
    "job_id" in value &&
    typeof value.job_id === "string" &&
    "media" in value &&
    Predicate.isObject(value.media) &&
    "input" in value &&
    Predicate.isObject(value.input) &&
    "engine" in value &&
    Predicate.isObject(value.engine) &&
    "output" in value &&
    "result" in value &&
    (value.result === "optimized" || value.result === "original_compatible")
  );
}

export interface MediaProcessorRuntime {
  readonly process: (job: NativeProcessorJob) => Promise<MediaProcessorRpcOutcome>;
}

async function ensureProcessorJobToken(ctx: DurableObjectState): Promise<string> {
  const stored = await ctx.storage.get<string>(PROCESSOR_TOKEN_KEY);
  if (stored) return stored;
  const token = crypto.randomUUID();
  await ctx.storage.put(PROCESSOR_TOKEN_KEY, token);
  return token;
}

async function connectReadyProcessor(ctx: DurableObjectState, token: string): Promise<Fetcher> {
  const container = ctx.container;
  if (!container) {
    throw new Error("the MEDIA_PROCESSOR container binding is unavailable in this Worker");
  }
  if (!container.running) {
    container.start({
      enableInternet: true,
      env: { PROCESSOR_JOB_TOKEN: token },
    });
    await container.setInactivityTimeout(PROCESSOR_INACTIVITY_TIMEOUT_MS);
  }
  const port = container.getTcpPort(PROCESSOR_ENGINE_PORT);
  const deadline = Date.now() + PROCESSOR_READY_TIMEOUT_MS;
  let lastError: unknown;
  for (;;) {
    try {
      const health = await port.fetch("http://processor/healthz", {
        signal: AbortSignal.timeout(5_000),
      });
      if (health.ok) return port;
    } catch (cause) {
      lastError = cause;
    }
    if (Date.now() >= deadline) {
      throw new Error("the media processor container did not become ready in time", {
        cause: lastError,
      });
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 250);
    });
  }
}

async function parseProcessorResponse(response: Response): Promise<MediaProcessorRpcOutcome> {
  const payload: unknown = await response.json();
  if (!response.ok) {
    const failure =
      Predicate.isObject(payload) && "error" in payload && isNativeProcessorFailure(payload.error)
        ? payload.error
        : undefined;
    return {
      error: {
        code: failure?.code ?? "engine_error",
        message: failure?.message ?? `The media processor answered with HTTP ${response.status}.`,
        retryable: failure?.retryable ?? response.status >= 500,
      },
      ok: false,
    };
  }
  if (!isNativeProcessorSuccess(payload)) {
    return {
      error: {
        code: "engine_error",
        message: "The media processor returned an unreadable result.",
        retryable: false,
      },
      ok: false,
    };
  }
  return { ok: true, result: payload };
}

async function executeProcessorJob(
  ctx: DurableObjectState,
  job: NativeProcessorJob,
): Promise<MediaProcessorRpcOutcome> {
  const invalid = validateJob(job);
  if (invalid) {
    return {
      error: { code: "invalid_request", message: invalid, retryable: false },
      ok: false,
    };
  }
  try {
    const token = await ensureProcessorJobToken(ctx);
    const port = await connectReadyProcessor(ctx, token);
    const response = await port.fetch("http://processor/process", {
      body: JSON.stringify(job),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.timeout(PROCESSOR_CONTAINER_TIMEOUT_MS),
    });
    return await parseProcessorResponse(response);
  } catch (cause) {
    return {
      error: {
        code: "engine_error",
        message:
          cause instanceof Error
            ? `The media processor could not complete the job: ${cause.message}`
            : "The media processor could not complete the job.",
        retryable: true,
      },
      ok: false,
    };
  }
}

export function createMediaProcessorRuntime(ctx: DurableObjectState): MediaProcessorRuntime {
  return {
    process: (job: NativeProcessorJob) => executeProcessorJob(ctx, job),
  };
}
