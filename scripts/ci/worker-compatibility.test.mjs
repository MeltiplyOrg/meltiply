import assert from "node:assert/strict";
import { test } from "node:test";

import { meltiplyWorkerCompatibility } from "../../infra/alchemy/worker-defaults.ts";
import { workerCompatibilityDate } from "../lib/worker-compatibility.ts";

test("compatibility date defaults to the Alchemy stack compatibility", () => {
  assert.equal(workerCompatibilityDate(), meltiplyWorkerCompatibility.date);
});

test("compatibility date honors a valid override and rejects malformed ones", () => {
  const original = process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
  try {
    process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE = "2026-01-15";
    assert.equal(workerCompatibilityDate(), "2026-01-15");
    process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE = "15/01/2026";
    assert.throws(() => workerCompatibilityDate(), /ISO calendar date/);
    process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE = "2026-02-30";
    assert.throws(() => workerCompatibilityDate(), /ISO calendar date/);
  } finally {
    if (original === undefined) delete process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
    else process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE = original;
  }
});
