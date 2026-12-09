import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkDocsLinks } from "./docs-links.mjs";

test("docs link checker accepts resolvable file links and ignores external or anchor links", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "docs"), { recursive: true });
    await writeFile(path.join(root, "docs", "target.md"), "# Target\n");
    await writeFile(
      path.join(root, "docs", "guide.md"),
      [
        "# Guide",
        "[file](target.md) [anchor](target.md#target) [self](#guide)",
        "[external](https://example.com/missing) [mail](mailto:a@example.com)",
        "[mail-style](https://staging.meltiply.com)",
      ].join("\n"),
    );
    assert.deepEqual(checkDocsLinks(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("docs link checker ignores build output under dist", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "dist", "docs"), { recursive: true });
    await writeFile(path.join(root, "dist", "docs", "built.md"), "[site root](/docs/missing)\n");
    assert.deepEqual(checkDocsLinks(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("docs link checker reports broken relative links with file and line", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "docs"), { recursive: true });
    await writeFile(
      path.join(root, "docs", "guide.md"),
      "# Guide\n\n[missing](../missing.md) and [gone](gone.md#section)\n",
    );
    const failures = checkDocsLinks(root);
    assert.equal(failures.length, 2);
    assert.match(failures[0], /^docs[/\\]guide\.md:3: broken link to \.\.\/missing\.md$/);
    assert.match(failures[1], /broken link to gone\.md#section$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
