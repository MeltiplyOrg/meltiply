import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  adoptionPlanCommand,
  assertZeroReplacementAdoptionPlan,
  runAdoptionPlan,
  saveAdoptionPlanArtifact,
  summarizeAdoptionPlan,
} from "./adoption-plan.mjs";

const safePlan = "Plan: 2 to create, 31 to adopted, 14 to update\n[Assets] adopted\n";
const replacePlan = "Plan: 1 to replace, 31 to adopted\n";

test("adoption plan summary counts every action and defaults missing actions to zero", () => {
  assert.deepEqual(summarizeAdoptionPlan(safePlan), {
    adopted: 31,
    create: 2,
    delete: 0,
    orphaned: 0,
    replace: 0,
    update: 14,
  });
});

test("adoption plan summary fails closed on a second Plan line covering a replacement", () => {
  assert.throws(
    () => assertZeroReplacementAdoptionPlan("Plan: 3 to adopted\nPlan: 1 to replace\n"),
    /exactly one/,
  );
  assert.throws(
    () => assertZeroReplacementAdoptionPlan("Plan: no resources\nPlan: 1 to delete\n"),
    /exactly one/,
  );
});

test("adoption plan summary fails closed on a repeated action segment", () => {
  assert.throws(
    () => assertZeroReplacementAdoptionPlan("Plan: 1 to replace, 0 to replace\n"),
    /repeats action: replace/,
  );
  assert.throws(
    () => assertZeroReplacementAdoptionPlan("Plan: 31 to adopted, 31 to adopted\n"),
    /repeats action: adopted/,
  );
});

test("adoption plan summary fails closed on no-resources and no-changes summaries", () => {
  assert.throws(() => summarizeAdoptionPlan("Plan: no resources\n"), /no resources or no changes/);
  assert.throws(() => summarizeAdoptionPlan("Plan: no changes\n"), /no resources or no changes/);
  assert.throws(() => assertZeroReplacementAdoptionPlan("Plan: no changes\n"), /no resources/);
});

test("saveAdoptionPlanArtifact writes the full plan and returns its SHA-256", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "adoption-plan-artifact-"));
  try {
    const outPath = path.join(outDir, "plan.txt");
    const digest = await saveAdoptionPlanArtifact(safePlan, outPath);
    assert.equal(digest, createHash("sha256").update(safePlan).digest("hex"));
    assert.equal(await readFile(outPath, "utf8"), safePlan);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("zero-replacement gate accepts adopted and update plans and strips ANSI colors", () => {
  const colored = `\x1B[1mPlan:\x1B[22m \x1B[35m31 to adopted\x1B[39m, \x1B[36m2 to update\x1B[39m\n`;
  assert.deepEqual(assertZeroReplacementAdoptionPlan(colored), {
    adopted: 31,
    create: 0,
    delete: 0,
    orphaned: 0,
    replace: 0,
    update: 2,
  });
});

test("zero-replacement gate rejects replace, delete, and orphaned actions", () => {
  assert.throws(() => assertZeroReplacementAdoptionPlan(replacePlan), /1 to replace/);
  assert.throws(
    () => assertZeroReplacementAdoptionPlan("Plan: 2 to delete, 1 to orphaned\n"),
    /2 to delete, 1 to orphaned/,
  );
});

test("adoption plan summary fails closed on empty or unparseable output", () => {
  assert.throws(() => summarizeAdoptionPlan(""), /empty/);
  assert.throws(() => summarizeAdoptionPlan("still planning...\n"), /no Plan summary/);
  assert.throws(() => summarizeAdoptionPlan("Plan: 1 to frobnicate\n"), /unknown action/);
});

test("adoption plan command always passes --adopt for managed stages only", () => {
  assert.deepEqual(adoptionPlanCommand("staging"), [
    "x",
    "alchemy",
    "plan",
    "--stage",
    "staging",
    "--detailed",
    "--no-input",
    "--adopt",
  ]);
  assert.throws(() => adoptionPlanCommand("pr-1"), /staging or production/);
  assert.throws(() => adoptionPlanCommand(undefined), /staging or production/);
});

test("runAdoptionPlan returns counts only for a zero-replacement plan", async () => {
  const calls = [];
  const result = await runAdoptionPlan({
    stage: "production",
    runCommand: async (command, args, options) => {
      calls.push({ args, command, cwd: options.cwd, env: options.env });
      return { code: 0, stderr: "", stdout: safePlan };
    },
  });
  assert.equal(result.counts.adopted, 31);
  assert.equal(calls[0].command, "bun");
  assert.equal(calls[0].env.CI, "true");
  await assert.rejects(
    runAdoptionPlan({
      stage: "staging",
      runCommand: async () => ({ code: 0, stderr: "", stdout: replacePlan }),
    }),
    /unsafe/,
  );
});
