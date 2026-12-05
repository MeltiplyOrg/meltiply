import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { newFindings, parseRenames } from "./slop-ratchet.mjs";

const finding = (file, rule = "complexity", detail = "") => ({ file, rule, detail });

test("existing findings pass, including after a rename", () => {
  const renames = parseRenames("M\0kept.ts\0R087\0old.ts\0new.ts\0A\0added.ts\0");
  assert.deepEqual([...renames], [["old.ts", "new.ts"]]);
  assert.deepEqual(
    newFindings(
      [finding("kept.ts"), finding("old.ts")],
      [finding("kept.ts"), finding("new.ts")],
      renames,
    ),
    [],
  );
});

test("a grown count reports every candidate in that file", () => {
  const head = [finding("kept.ts"), finding("kept.ts")];
  assert.deepEqual(newFindings([finding("kept.ts")], head, new Map()), head);
});

test("fixing one finding does not pay for another rule, file, or advisory", () => {
  const head = [
    finding("kept.ts", "max-depth"),
    finding("other.ts"),
    finding("package.json", "audit", "new advisory"),
  ];
  const base = [finding("kept.ts"), finding("package.json", "audit", "old advisory")];
  assert.deepEqual(newFindings(base, head, new Map()), head);
});

test("pull request ratchets compare against the live base branch", () => {
  const workflow = readFileSync(
    resolve(import.meta.dirname, "../../.github/workflows/ci.yml"),
    "utf8",
  );
  const line = workflow.match(/RATCHET_BASE: (.+)/u)?.[1] ?? "";
  assert.match(line, /github\.event\.pull_request\.base\.ref/u);
  assert.doesNotMatch(line, /github\.event\.pull_request\.base\.sha/u);
});
