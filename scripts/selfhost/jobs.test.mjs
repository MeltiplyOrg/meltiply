import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore } from "./jobs.mjs";

function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "meltiply-jobs-"));
  let time = 1000000;
  const policies = {
    publishing: {
      maxBatchSize: 5,
      maxRetries: 2,
      retryDelay: 30,
      deadLetterQueue: "publishing-dlq",
      ...options,
    },
    "publishing-dlq": { deadLetter: true, source: "publishing" },
    "schedule-hourly": {
      maxBatchSize: 1,
      maxRetries: 10,
      retryDelay: 60,
      deadLetterQueue: "schedule-hourly-dlq",
    },
  };
  let store = new JobStore(join(directory, "jobs.sqlite"), policies, () => time);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });
  return {
    get store() {
      return store;
    },
    advance(milliseconds) {
      time += milliseconds;
    },
    restart() {
      store.close();
      store = new JobStore(join(directory, "jobs.sqlite"), policies, () => time);
    },
  };
}

test("acknowledged delayed sends survive restart and cannot be delivered early", (t) => {
  const f = fixture(t);
  f.store.enqueue("publishing", [{ body: { distribution: "one" }, delaySeconds: 60 }]);
  f.restart();
  assert.deepEqual(f.store.claim("publishing"), []);
  f.advance(60000);
  const rows = f.store.claim("publishing");
  assert.deepEqual(
    rows.map((row) => row.body),
    [{ distribution: "one" }],
  );
  f.store.settle("publishing", rows, { outcome: "ok" });
  f.restart();
  assert.deepEqual(f.store.counts(), []);
});

test("a crashed consumer's lease prevents early delivery but recovers with incremented attempts", (t) => {
  const f = fixture(t);
  f.store.enqueue("publishing", [{ body: "intent" }]);
  const [first] = f.store.claim("publishing");
  f.restart();
  assert.deepEqual(f.store.claim("publishing"), []);
  f.advance(900000);
  const [recovered] = f.store.claim("publishing");
  assert.equal(recovered.id, first.id);
  assert.equal(recovered.attempts, 2);
});

test("explicit acknowledgments survive batch failure while remaining messages retry at their own delay", (t) => {
  const f = fixture(t);
  f.store.enqueue("publishing", [{ body: "accepted" }, { body: "retry" }]);
  const rows = f.store.claim("publishing");
  f.store.settle("publishing", rows, {
    outcome: "exception",
    explicitAcks: [rows[0].id],
    retryMessages: [{ msgId: rows[1].id, delaySeconds: 7 }],
    retryBatch: { retry: true, delaySeconds: 20 },
  });
  f.restart();
  f.advance(6999);
  assert.deepEqual(f.store.claim("publishing"), []);
  f.advance(1);
  assert.deepEqual(
    f.store.claim("publishing").map((row) => row.body),
    ["retry"],
  );
});

test("exhausted retries persist in the DLQ, never auto-consume, and bounded replay resets attempts", (t) => {
  const f = fixture(t, { maxRetries: 0 });
  f.store.enqueue("publishing", [{ body: "one" }, { body: "two" }]);
  f.store.settle("publishing", f.store.claim("publishing"), { outcome: "exception" });
  f.restart();
  assert.deepEqual(f.store.claim("publishing-dlq"), []);
  assert.deepEqual(
    f.store.counts().map(({ queue, count }) => [queue, count]),
    [["publishing-dlq", 2]],
  );
  assert.equal(f.store.replay("publishing-dlq", 1), 1);
  const rows = f.store.claim("publishing");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attempts, 1);
  assert.deepEqual(
    f.store.counts().map(({ queue, count }) => [queue, count]),
    [
      ["publishing", 1],
      ["publishing-dlq", 1],
    ],
  );
});

test("invalid or oversized batches are rejected atomically", (t) => {
  const f = fixture(t);
  assert.throws(() => f.store.enqueue("missing", [{ body: "lost" }]), /Unknown queue/);
  assert.throws(
    () => f.store.enqueue("publishing", [{ body: "first" }, { body: "x".repeat(128001) }]),
    /128000/,
  );
  assert.throws(
    () => f.store.enqueue("publishing", [{ body: "first" }, { body: undefined }]),
    /serializable/,
  );
  assert.deepEqual(f.store.counts(), []);
});

test("schedule slots persist without duplicates and downtime coalesces into a current sweep", (t) => {
  const f = fixture(t);
  f.store.schedule("schedule-hourly", 3600000, "0 * * * *");
  f.restart();
  f.store.schedule("schedule-hourly", 3600000, "0 * * * *");
  const first = f.store.claim("schedule-hourly");
  assert.equal(first.length, 1);
  f.store.settle("schedule-hourly", first, { outcome: "ok" });
  f.advance(4 * 3600000);
  f.store.schedule("schedule-hourly", 3600000, "0 * * * *");
  const next = f.store.claim("schedule-hourly");
  assert.deepEqual(
    next.map((row) => row.body),
    [{ cron: "0 * * * *", scheduledTime: 14400000 }],
  );
});

test("a failed schedule record leaves its job available after restart", (t) => {
  const f = fixture(t);
  const name = "schedule-hourly";
  f.store.schedule(name, 3600000, "0 * * * *");
  const rows = f.store.claim(name);
  f.store.db.exec(`CREATE TEMP TRIGGER fail_schedule_record BEFORE INSERT ON schedule_deliveries
    BEGIN SELECT RAISE(ABORT, 'test schedule record failed'); END`);
  assert.throws(() => f.store.settle(name, rows, { outcome: "ok" }), /test schedule record failed/);
  f.restart();
  f.advance(900000);
  const retry = f.store.claim(name);
  assert.equal(retry.length, 1);
  assert.equal(retry[0].id, rows[0].id);
  f.store.settle(name, retry, { outcome: "ok" });
  assert.equal(f.store.scheduleDeliveries()[0].outcome, "ok");
  assert.deepEqual(f.store.counts(), []);
});

test("schedule deliveries persist across restart and the latest outcome wins", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.store.scheduleDeliveries(), []);
  const name = "schedule-hourly";
  f.store.schedule(name, 3600000, "0 * * * *");
  f.store.settle(name, f.store.claim(name), { outcome: "exception" });
  assert.equal(f.store.scheduleDeliveries()[0].outcome, "exception");
  assert.deepEqual(f.store.claim(name), []);
  f.advance(60000);
  f.store.settle(name, f.store.claim(name), { outcome: "ok" });
  f.restart();
  assert.deepEqual(
    f.store.scheduleDeliveries().map((row) => ({ ...row })),
    [
      {
        name: "schedule-hourly",
        cron: "0 * * * *",
        scheduled_time: 0,
        delivered: 1060000,
        outcome: "ok",
      },
    ],
  );
});
