import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sources = [
  "compose.selfhost.yml",
  "scripts/selfhost/Dockerfile",
  "scripts/cloudflare-local/compose.yml",
  "scripts/cloudflare-local/teardown.test.sh",
  ".github/workflows/extended.yml",
].map((path) => [path, readFileSync(resolve(root, path), "utf8")]);

function assertOnePostgresMajor(files) {
  const majors = files.map(([path, text]) => {
    const found = [...text.matchAll(/\bpostgres:(?<major>\d+)[.-]/gu)].map(
      (match) => match.groups.major,
    );
    assert.ok(found.length > 0, `${path} must pin a postgres image version`);
    return [path, found];
  });
  assert.equal(
    new Set(majors.flatMap(([, found]) => found)).size,
    1,
    `pin one PostgreSQL major everywhere; a new major cannot open existing data: ${JSON.stringify(majors)}`,
  );
}

test("every PostgreSQL image uses the same major", () => {
  assertOnePostgresMajor(sources);
});

test("a PostgreSQL major bumped in one file is rejected", () => {
  const broken = sources.map(([path, text]) => [
    path,
    path === "compose.selfhost.yml" ? text.replace(/postgres:\d+/u, "postgres:99") : text,
  ]);
  assert.throws(() => assertOnePostgresMajor(broken), /pin one PostgreSQL major everywhere/u);
});
