import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  baselineLockViolations,
  extendLock,
  lockViolations,
  unlockedMigrations,
} from "./migration-lock.mjs";

const first = { checksum: "a".repeat(64), name: "001_first.sql" };
const second = { checksum: "b".repeat(64), name: "002_second.sql" };
const locked = { [first.name]: first.checksum };

describe("migration lock", () => {
  it("accepts unchanged migrations", () => {
    assert.deepEqual(lockViolations(locked, [first, second]), []);
  });

  it("rejects an edited migration", () => {
    const edited = { ...first, checksum: "c".repeat(64) };
    assert.match(
      lockViolations(locked, [edited])[0],
      /001_first\.sql: applied migration was edited/,
    );
  });

  it("rejects a removed migration", () => {
    assert.match(
      lockViolations(locked, [second])[0],
      /001_first\.sql: applied migration was removed/,
    );
  });

  it("rejects editing an applied migration and regenerating its lock together", (t) => {
    const root = mkdtempSync(join(tmpdir(), "migration-lock-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "--quiet");
    mkdirSync(join(root, "packages/database"), { recursive: true });
    writeFileSync(join(root, "packages/database/migrations.lock.json"), JSON.stringify(locked));
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "baseline",
    );
    const base = git("rev-parse", "HEAD");
    const edited = { ...first, checksum: "c".repeat(64) };
    assert.deepEqual(lockViolations({ [first.name]: edited.checksum }, [edited, second]), []);
    assert.match(
      baselineLockViolations(root, base, [edited, second])[0],
      /applied migration was edited/,
    );
    assert.match(baselineLockViolations(root, base, [second])[0], /applied migration was removed/);
    assert.deepEqual(baselineLockViolations(root, base, [first, second]), []);
  });

  it("reports migrations missing from the lock", () => {
    assert.deepEqual(unlockedMigrations(locked, [first, second]), [second.name]);
  });

  it("extends the lock without rewriting recorded checksums", () => {
    const edited = { ...first, checksum: "c".repeat(64) };
    assert.deepEqual(extendLock(locked, [edited, second]), {
      [first.name]: first.checksum,
      [second.name]: second.checksum,
    });
  });
});
