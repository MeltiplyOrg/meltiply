import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { missingTestReferences } from "./test-references.mjs";

function missingIn(t, files) {
  const root = mkdtempSync(join(tmpdir(), "test-references-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return missingTestReferences(root).map((message) =>
    message.slice(0, message.indexOf(" matches")),
  );
}

function workflow(...steps) {
  return `jobs:\n  check:\n    steps:\n${steps.join("\n")}\n`;
}

describe("test file references", () => {
  it("rejects a workflow naming a renamed test file", (t) => {
    const files = {
      ".github/workflows/extended.yml": workflow(
        "      - run: bun run --cwd workers/api --no-install vp test run test/actor.test.ts",
      ),
      "workers/api/test/actor.node.test.ts": "",
    };

    assert.deepEqual(missingIn(t, files), [
      ".github/workflows/extended.yml: workers/api/test/actor.test.ts",
    ]);
  });

  it("resolves --cwd, cd, working-directory, continuations, and globs", (t) => {
    const files = {
      ".github/workflows/ci.yml": workflow(
        "      - name: Flags\n        run: |\n          bun run --cwd app test src/a.test.ts || status=1\n          node --test lint/*.test.mjs",
        '      - name: Directory\n        working-directory: app\n        run: |\n          bun run test --grep "a|b" src/a.test.ts \\\n            e2e/b.spec.ts',
        "      - name: Change\n        run: |\n          cd app\n          bun run test src/a.test.ts\n          cd ..\n          ./app/c.test.sh",
      ),
      "app/c.test.sh": "",
      "app/e2e/b.spec.ts": "",
      "app/src/a.test.ts": "",
      "lint/rules.test.mjs": "",
    };

    assert.deepEqual(missingIn(t, files), []);
  });

  it("rejects package scripts and globs that match nothing", (t) => {
    const files = {
      "package.json": JSON.stringify({ scripts: { test: "node --test lint/*.test.mjs" } }),
      "packages/database/package.json": JSON.stringify({
        scripts: { test: "vp test run --exclude test/rls.test.ts && ./gone.test.sh" },
      }),
      "packages/database/test/rls.test.ts": "",
    };

    assert.deepEqual(missingIn(t, files), [
      "package.json: lint/*.test.mjs",
      "packages/database/package.json: packages/database/gone.test.sh",
    ]);
  });
});
