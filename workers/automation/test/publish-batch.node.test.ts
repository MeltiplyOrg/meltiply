import { describe, expect, it } from "vite-plus/test";

import { consumePublishPartitions } from "../src/publish-batch";

function message(id: string): Message<unknown> {
  return {
    attempts: 0,
    ack: () => undefined,
    body: { id },
    id,
    retry: () => undefined,
    timestamp: new Date(0),
  };
}

function signal() {
  let mark!: () => void;
  const promise = new Promise<void>((resolve) => {
    mark = resolve;
  });
  return { mark, promise };
}

describe("consumePublishPartitions", () => {
  it("runs independent account partitions concurrently up to four workers", async () => {
    const gate = signal();
    const fourStarted = signal();
    const started: string[] = [];
    const consuming = consumePublishPartitions(
      [["a1"], ["b1"], ["c1"], ["d1"], ["e1"]].map((partition) => partition.map(message)),
      async (item) => {
        started.push(item.id);
        if (started.length === 4) fourStarted.mark();
        await gate.promise;
      },
    );
    await fourStarted.promise;
    // Four workers pick up the first four partitions; the fifth waits.
    expect([...started].sort()).toEqual(["a1", "b1", "c1", "d1"]);
    gate.mark();
    await consuming;
    expect([...started].sort()).toEqual(["a1", "b1", "c1", "d1", "e1"]);
  });

  it("keeps messages within one account partition strictly sequential", async () => {
    const gate = signal();
    const bothStarted = signal();
    const started: string[] = [];
    const consuming = consumePublishPartitions(
      [["a1", "a2"].map(message), ["b1"].map(message)],
      async (item) => {
        started.push(item.id);
        if (started.includes("a1") && started.includes("b1")) bothStarted.mark();
        if (item.id === "a1") await gate.promise;
      },
    );
    await bothStarted.promise;
    expect(started).not.toContain("a2");
    gate.mark();
    await consuming;
    expect(started.indexOf("a1")).toBeLessThan(started.indexOf("a2"));
  });

  it("stops a failed partition at the failing message but settles the others", async () => {
    const consumed: string[] = [];
    const failure = new Error("provider unavailable");
    const consuming = consumePublishPartitions(
      [["a1", "a2"].map(message), ["b1"].map(message)],
      async (item) => {
        consumed.push(item.id);
        if (item.id === "a1") throw failure;
      },
    );
    const error = await consuming.catch((cause: unknown) => cause);
    expect(consumed).not.toContain("a2");
    expect(consumed).toContain("b1");
    expect(error).toBeInstanceOf(AggregateError);
    if (!(error instanceof AggregateError)) throw new Error("expected AggregateError");
    expect(error.errors).toEqual([failure]);
  });
});
