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

// https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/
const hyperdriveMaxMajor = 18;

function assertSupportedPostgresMajor(files) {
  const majors = files.map(([path, text]) => {
    const found = [...text.matchAll(/\bpostgres:(?<major>\d+)[.-]/gu)].map(
      (match) => match.groups.major,
    );
    assert.ok(found.length > 0, `${path} must pin a postgres image version`);
    return [path, found];
  });
  const distinct = new Set(majors.flatMap(([, found]) => found));
  assert.equal(
    distinct.size,
    1,
    `pin one PostgreSQL major everywhere; a new major cannot open existing data: ${JSON.stringify(majors)}`,
  );
  assert.ok(
    Number([...distinct][0]) <= hyperdriveMaxMajor,
    `use PostgreSQL ${hyperdriveMaxMajor} or older until Hyperdrive supports a newer major`,
  );
}

test("every PostgreSQL image uses the same major", () => {
  assertSupportedPostgresMajor(sources);
});

test("a PostgreSQL major bumped in one file is rejected", () => {
  const broken = sources.map(([path, text]) => [
    path,
    path === "compose.selfhost.yml" ? text.replace(/postgres:\d+/u, "postgres:99") : text,
  ]);
  assert.throws(() => assertSupportedPostgresMajor(broken), /pin one PostgreSQL major everywhere/u);
});

test("a PostgreSQL major newer than Hyperdrive supports is rejected everywhere at once", () => {
  const broken = sources.map(([path, text]) => [
    path,
    text.replace(/\bpostgres:\d+/gu, `postgres:${hyperdriveMaxMajor + 1}`),
  ]);
  assert.throws(() => assertSupportedPostgresMajor(broken), /until Hyperdrive supports/u);
});
