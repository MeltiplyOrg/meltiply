import { RequestContext } from "@meltiply/domain";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { CoreApiError } from "../api-errors";
import { fromPromise } from "./route";

const testContext = {
  environment: "test",
  requestId: "req-1",
  service: "api",
  traceId: "trace-1",
  version: "test",
} as const;

function runRoute<A, E>(effect: Effect.Effect<A, E, RequestContext>): Promise<A> {
  return Effect.runPromise(Effect.provideService(effect, RequestContext, testContext));
}

describe("fromPromise", () => {
  it("resolves synchronous values and native promises", async () => {
    expect(await runRoute(fromPromise(() => "sync"))).toBe("sync");
    expect(await runRoute(fromPromise(() => Promise.resolve("async")))).toBe("async");
  });

  it("awaits non-Promise thenables such as Cloudflare RPC promises", async () => {
    const rpcThenable: PromiseLike<{ provider: string }> = {
      then(onfulfilled) {
        return Promise.resolve({ provider: "instagram" }).then(onfulfilled);
      },
    };
    expect(Object.getPrototypeOf(rpcThenable)).toBe(Object.prototype);
    expect(await runRoute(fromPromise(() => rpcThenable))).toEqual({ provider: "instagram" });
  });

  it("maps CoreApiError rejections from non-Promise thenables", async () => {
    const rejectedThenable: PromiseLike<never> = {
      then(_onfulfilled, onrejected) {
        return Promise.reject(new CoreApiError(400, "invalid_request", "Bad RPC")).then(
          undefined,
          onrejected,
        );
      },
    };
    await expect(runRoute(fromPromise(() => rejectedThenable))).rejects.toThrow("Bad RPC");
  });
});
