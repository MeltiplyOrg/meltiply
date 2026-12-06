import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { claimJobLease, type JobLeaseInput } from "../src/job-lease";
import { fakeTransactionClient, type FakeQueryResult } from "./test-doubles";

const input: JobLeaseInput = {
  aggregateId: "00000000-0000-4000-8000-000000000001",
  aggregateType: "distribution",
  eventKey: "outbox:event-1",
  jobType: "distribution.publish.requested",
  leaseSeconds: 300,
  orgId: "00000000-0000-4000-8000-000000000002",
};

function clientReturning(
  responses: (text: string) => FakeQueryResult,
  calls: Array<{ text: string; values?: readonly unknown[] }>,
) {
  return fakeTransactionClient((text, values) => {
    calls.push(values === undefined ? { text } : { text, values });
    return Effect.succeed(responses(text));
  });
}

describe("claimJobLease", () => {
  it("claims a new or recoverable lease without a second read", async () => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
    const client = clientReturning(
      () => ({ rowCount: 1, rows: [{ event_key: input.eventKey }] }),
      calls,
    );

    await expect(Effect.runPromise(claimJobLease(client, input))).resolves.toBe("claimed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toContain("INSERT INTO async_job_events");
    expect(calls[0]?.values).toContain(input.eventKey);
    expect(calls[0]?.values).toContain(input.jobType);
    expect(calls[0]?.values).toContain(input.aggregateId);
    expect(calls[0]?.values).toContain(input.orgId);
    expect(calls[0]?.values).toContain(input.aggregateType);
    expect(calls[0]?.values).toContain(input.leaseSeconds);
    const insertText = calls[0]?.text ?? "";
    expect(insertText.indexOf("DO UPDATE SET")).toBeLessThan(
      insertText.indexOf("WHERE (async_job_events.outcome"),
    );
  });

  it("distinguishes an active lease from a settled event", async () => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
    const client = clientReturning(
      (text) =>
        text.includes("INSERT INTO async_job_events")
          ? { rowCount: 0, rows: [] }
          : { rows: [{ outcome: "processing" }] },
      calls,
    );

    await expect(Effect.runPromise(claimJobLease(client, input))).resolves.toBe("processing");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.text).toContain("SELECT outcome FROM async_job_events");
    expect(calls[1]?.values).toEqual([input.eventKey]);
  });

  it.each([
    { name: "succeeded", outcome: "succeeded" },
    { name: "skipped", outcome: "skipped" },
    { name: "missing", outcome: undefined },
  ])("treats a $name event as settled", async ({ outcome }) => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
    const client = clientReturning(
      (text) =>
        text.includes("INSERT INTO async_job_events")
          ? { rowCount: 0, rows: [] }
          : outcome === undefined
            ? { rows: [] }
            : { rows: [{ outcome }] },
      calls,
    );

    await expect(Effect.runPromise(claimJobLease(client, input))).resolves.toBe("settled");
  });
});
