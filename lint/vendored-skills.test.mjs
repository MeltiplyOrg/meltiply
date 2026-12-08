import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

test("agent skills are not vendored", () => {
  assert.equal(
    execFileSync("git", ["ls-files", ".agents", ".claude/skills"], {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
    }),
    "",
    "Install generic skills in your agent tool, not here; narrow this contract before adding a Meltiply-only skill",
  );
});
