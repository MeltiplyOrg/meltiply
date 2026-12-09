import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

test("docs link checker reports multiline and reference-style broken links", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "docs"), { recursive: true });
    await writeFile(
      path.join(root, "docs", "guide.md"),
      [
        "# Guide",
        "",
        "[multi",
        "line](missing-multiline.md)",
        "",
        "[reference][r1]",
        "",
        "[r1]: missing-reference.md",
        "",
        "[angle](<missing-angle.md>)",
      ].join("\n"),
    );
    const failures = checkDocsLinks(root);
    assert.equal(failures.length, 3, failures.join("\n"));
    assert.match(failures[0], /^docs[/\\]guide\.md:3: broken link to missing-multiline\.md$/);
    assert.match(failures[1], /^docs[/\\]guide\.md:10: broken link to missing-angle\.md$/);
    assert.match(failures[2], /^docs[/\\]guide\.md:8: broken link to missing-reference\.md$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("docs link checker accepts angle-bracket targets that exist", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "docs"), { recursive: true });
    await writeFile(path.join(root, "docs", "target.md"), "# Target\n");
    await writeFile(
      path.join(root, "docs", "guide.md"),
      "# Guide\n\n[angle](<target.md>) and [ref][r]\n\n[r]: <target.md>\n",
    );
    assert.deepEqual(checkDocsLinks(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("docs link checker follows symlinked directories", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "docs-links-"));
  try {
    await mkdir(path.join(root, "real"), { recursive: true });
    await writeFile(path.join(root, "real", "linked.md"), "[missing](gone.md)\n");
    await symlink(path.join(root, "real"), path.join(root, "linked-docs"), "dir");
    const failures = checkDocsLinks(root);
    assert.equal(failures.length, 1, failures.join("\n"));
    assert.match(failures[0], /linked\.md:1: broken link to gone\.md$/);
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
