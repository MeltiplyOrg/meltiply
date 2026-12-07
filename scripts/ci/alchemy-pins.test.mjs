import assert from "node:assert/strict";
import { test } from "node:test";

import { alchemyVersionEntries, findAlchemyPinViolations } from "./alchemy-pins.mjs";

const manifest = (dependencies) => ({ dependencies });

test("collects alchemy package versions from dependency sections and catalogs", () => {
  const entries = alchemyVersionEntries({
    dependencies: { alchemy: "2.0.0-beta.88" },
    devDependencies: { "@alchemy.run/cloudflare": "2.0.0-beta.88" },
    catalog: { "@alchemy.run/test": "2.0.0-beta.88" },
    catalogs: { infra: { "@alchemy.run/github": "2.0.0-beta.88" } },
  });
  assert.deepEqual(
    entries.map(({ name, spec }) => [name, spec]),
    [
      ["alchemy", "2.0.0-beta.88"],
      ["@alchemy.run/cloudflare", "2.0.0-beta.88"],
      ["@alchemy.run/test", "2.0.0-beta.88"],
      ["@alchemy.run/github", "2.0.0-beta.88"],
    ],
  );
});

test("passes when every alchemy package uses the same exact version", () => {
  assert.deepEqual(
    findAlchemyPinViolations([
      {
        file: "package.json",
        manifest: {
          dependencies: {
            alchemy: "2.0.0-beta.88",
            "@alchemy.run/cloudflare": "2.0.0-beta.88",
          },
        },
      },
      {
        file: "workers/api/package.json",
        manifest: manifest({ "@alchemy.run/test": "2.0.0-beta.88" }),
      },
    ]),
    [],
  );
});

test("fails on ranges and non-registry specs", () => {
  for (const spec of ["^2.0.0-beta.88", "~2.0.0-beta.88", "catalog:", "latest", "*"]) {
    const violations = findAlchemyPinViolations([
      { file: "package.json", manifest: manifest({ alchemy: spec }) },
    ]);
    assert.equal(violations.length, 1, spec);
    assert.match(violations[0], /exact semver version/);
  }
});

test("rejects non-string alchemy dependency specs", () => {
  const violations = findAlchemyPinViolations([
    { file: "package.json", manifest: manifest({ alchemy: 2 }) },
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /non-string spec/);
});

test("rejects ranges in version-qualified and parent>child override keys", () => {
  for (const overrides of [
    { "alchemy@2.0.0-beta.88": "^2.0.0-beta.88" },
    { "alchemy@>=2.0.0-beta.88": "^2.0.0-beta.88" },
    { "alchemy@>2.0.0-beta.87": "^2.0.0-beta.88" },
    { "@alchemy.run/node-utils@>=2.0.0-beta.88": "^2.0.0-beta.88" },
    { "alchemy>@alchemy.run/node-utils": "^2.0.0-beta.88" },
    { "someparent > alchemy@2.0.0-beta.88": "^2.0.0-beta.88" },
    { "someparent@>=1.0.0 > @alchemy.run/node-utils@>=2.0.0-beta.88": "^2.0.0-beta.88" },
  ]) {
    const violations = findAlchemyPinViolations([
      {
        file: "package.json",
        manifest: {
          dependencies: { alchemy: "2.0.0-beta.88" },
          overrides,
        },
      },
    ]);
    assert.equal(violations.length, 1, JSON.stringify(overrides));
    assert.match(violations[0], /exact semver version/);
  }
});

test("rejects divergent exact versions in >= range-qualified overrides while ignoring non-alchemy leaves", () => {
  for (const overrides of [
    { "alchemy@>=2.0.0-beta.88": "2.0.0-beta.87" },
    { "@alchemy.run/node-utils@>=2.0.0-beta.88": "2.0.0-beta.87" },
    { "someparent@>=1.0.0 > alchemy@>=2.0.0-beta.88": "2.0.0-beta.87" },
  ]) {
    const violations = findAlchemyPinViolations([
      {
        file: "package.json",
        manifest: {
          dependencies: { alchemy: "2.0.0-beta.88" },
          overrides,
        },
      },
    ]);
    assert.equal(violations.length, 1, JSON.stringify(overrides));
    assert.match(violations[0], /versions diverge/);
  }

  assert.deepEqual(
    findAlchemyPinViolations([
      {
        file: "package.json",
        manifest: {
          dependencies: { alchemy: "2.0.0-beta.88" },
          overrides: {
            "alchemy@>=2.0.0-beta.88 > undici@>=7.0.0": "8.14.0",
            "alchemy > undici": "8.14.0",
          },
        },
      },
    ]),
    [],
  );
});

test("rejects nested object overrides for alchemy packages", () => {
  for (const overrides of [
    { alchemy: { ".": "^2.0.0-beta.88" } },
    { "alchemy@2.0.0-beta.88": { ".": "^2.0.0-beta.88" } },
    { someparent: { alchemy: "^2.0.0-beta.88" } },
  ]) {
    const violations = findAlchemyPinViolations([
      {
        file: "package.json",
        manifest: {
          dependencies: { alchemy: "2.0.0-beta.88" },
          overrides,
        },
      },
    ]);
    assert.equal(violations.length, 1, JSON.stringify(overrides));
    assert.match(violations[0], /exact semver version/);
  }
});

test("fails when alchemy package versions diverge", () => {
  const violations = findAlchemyPinViolations([
    { file: "package.json", manifest: manifest({ alchemy: "2.0.0-beta.88" }) },
    {
      file: "infra/package.json",
      manifest: manifest({ "@alchemy.run/cloudflare": "2.0.0-beta.89" }),
    },
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /versions diverge/);
  assert.match(violations[0], /2\.0\.0-beta\.88/);
  assert.match(violations[0], /2\.0\.0-beta\.89/);
});

test("fails when the alchemy foundation dependency is removed", () => {
  assert.deepEqual(findAlchemyPinViolations([{ file: "package.json", manifest: {} }]), [
    "no alchemy or @alchemy.run/* dependency is declared",
  ]);
});
