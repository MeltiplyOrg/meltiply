import assert from "node:assert/strict";
import test from "node:test";

import { assertBootstrapPlanCreatesOnly, summarizePlanCounts } from "./bootstrap-plan.mjs";

test("bootstrap plan gate accepts a creates-only plan and strips ANSI colors", () => {
  const colored = "\x1B[1mPlan:\x1B[22m \x1B[35m47 to create\x1B[39m\n";
  assert.deepEqual(assertBootstrapPlanCreatesOnly(colored), {
    adopted: 0,
    create: 47,
    delete: 0,
    orphaned: 0,
    replace: 0,
    update: 0,
  });
});

test("bootstrap plan gate rejects update, replace, delete, orphaned, and adopted actions", () => {
  for (const plan of [
    "Plan: 40 to create, 7 to update\n",
    "Plan: 46 to create, 1 to replace\n",
    "Plan: 46 to create, 1 to delete\n",
    "Plan: 46 to create, 1 to orphaned\n",
    "Plan: 46 to create, 1 to adopted\n",
  ]) {
    assert.throws(() => assertBootstrapPlanCreatesOnly(plan), /not creates-only/);
  }
});

test("bootstrap plan gate allows binding changes on creates but rejects tasks and unparsed remainder", () => {
  assert.deepEqual(assertBootstrapPlanCreatesOnly("Plan: 47 to create, 12 binding changes\n"), {
    adopted: 0,
    create: 47,
    delete: 0,
    orphaned: 0,
    replace: 0,
    update: 0,
  });
  for (const plan of [
    "Plan: 47 to create, 12 binding changes, 3 tasks\n",
    "Plan: 40 to create, 7 update\n",
    "Plan: 5 to create, 1 replacement pending\n",
    "Plan: 47 to create, 12 binding changes, 1 binding changes\n",
  ]) {
    assert.throws(() => assertBootstrapPlanCreatesOnly(plan), /unrecognized|repeats/);
    assert.throws(() => summarizePlanCounts(plan), /unrecognized|repeats/);
  }
});

test("bootstrap plan gate fails closed on empty, ambiguous, or malformed summaries", () => {
  assert.throws(() => summarizePlanCounts(""), /empty/);
  assert.throws(() => summarizePlanCounts("still planning\n"), /no Plan summary/);
  assert.throws(
    () => summarizePlanCounts("Plan: 3 to create\nPlan: 1 to replace\n"),
    /exactly one/,
  );
  assert.throws(() => summarizePlanCounts("Plan: 1 to create, 1 to create\n"), /repeats action/);
  assert.throws(() => summarizePlanCounts("Plan: 1 to frobnicate\n"), /unknown action/);
  assert.throws(() => summarizePlanCounts("Plan: no changes\n"), /no resources or no changes/);
  assert.throws(() => assertBootstrapPlanCreatesOnly("Plan: no resources\n"), /no resources/);
  assert.throws(
    () => assertBootstrapPlanCreatesOnly("Plan: 0 to create, 0 to update\n"),
    /creates nothing/,
  );
});
