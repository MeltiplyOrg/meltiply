import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { exportOtlpSpan } from "../src/otlp";
import { otlpTracePayload } from "../src/otlp-payload";

const span = {
  endTimeMs: 1000,
  name: "test-span",
  service: "api",
  startTimeMs: 500,
  status: "ok",
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
} as const;

function collector(answer: typeof fetch = () => Promise.resolve(new Response("ok"))) {
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    requests.push([url, init]);
    return answer(url, init);
  });
  return requests;
}

beforeAll(async () => {
  collector();
  await exportOtlpSpan({ ENVIRONMENT: "test" }, span);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("exportOtlpSpan", () => {
  it.each(["local", "selfhost", "test"])("a span in the %s environment", async (ENVIRONMENT) => {
    const requests = collector();

    await exportOtlpSpan({ ENVIRONMENT }, span);

    expect(requests).toEqual([
      [
        "http://127.0.0.1:4318/v1/traces",
        {
          body: JSON.stringify(otlpTracePayload(ENVIRONMENT, span)),
          headers: { "Content-Type": "application/json" },
          method: "POST",
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
  });

  it("a configured collector endpoint", async () => {
    const requests = collector();
    const endpoint = "http://tempo:4318/v1/traces";

    await exportOtlpSpan({ ENVIRONMENT: "test", OTLP_TRACES_ENDPOINT: endpoint }, span);

    expect((requests[0] as [string, RequestInit])[0]).toEqual(endpoint);
  });

  it("a span in production", async () => {
    const requests = collector();

    await exportOtlpSpan({ ENVIRONMENT: "production" }, span);

    expect(requests).toEqual([]);
  });

  it("a collector that is down", async () => {
    collector(() => Promise.reject(new TypeError("offline")));

    await expect(exportOtlpSpan({ ENVIRONMENT: "test" }, span)).resolves.toEqual(undefined);
  });

  it("bounds a collector that never responds", async () => {
    vi.useFakeTimers();
    collector(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    let settled = false;
    const exported = exportOtlpSpan({ ENVIRONMENT: "test" }, span).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(149);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await exported;
    expect(settled).toBe(true);
    vi.useRealTimers();
  });
});
