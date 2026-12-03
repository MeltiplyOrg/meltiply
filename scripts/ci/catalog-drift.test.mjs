import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  catalogDrift,
  catalogEntries,
  manifestViolations,
  overrideDeclarations,
  overridePackageName,
  testRunnerViolations,
} from "./catalog-drift.mjs";

const entries = catalogEntries({
  catalog: {
    hono: "4.13.16",
    pg: "8.22.0",
    typescript: "^7.0.2",
    zod: "4.6.7",
  },
  catalogs: {
    typescript5: {
      typescript: "5.9.3",
    },
  },
});

describe("catalog drift", () => {
  it("rejects workspace drift and names the catalog entry to use", () => {
    const violations = manifestViolations({
      entries,
      manifest: { dependencies: { zod: "4.6.6" } },
      path: "workers/api/package.json",
      useCatalogReferences: true,
    });

    assert.equal(violations.length, 1);
    assert.match(
      violations[0],
      /workers\/api\/package\.json: dependencies\.zod declares "4\.6\.6"; use catalog: from catalog\.zod \(4\.6\.7\)/,
    );
  });

  it("accepts the catalog reference that fixes workspace drift", () => {
    assert.deepEqual(
      manifestViolations({
        entries,
        manifest: { dependencies: { zod: "catalog:" } },
        path: "workers/api/package.json",
        useCatalogReferences: true,
      }),
      [],
    );
  });

  it("rejects a self-host range and accepts the exact catalog version", () => {
    const drifted = manifestViolations({
      entries,
      manifest: { dependencies: { pg: "^8.22.0" } },
      path: "scripts/selfhost/package.json",
      useCatalogReferences: false,
    });
    assert.equal(drifted.length, 1);
    assert.match(
      drifted[0],
      /scripts\/selfhost\/package\.json: dependencies\.pg declares "\^8\.22\.0"; use 8\.22\.0 from catalog\.pg/,
    );

    assert.deepEqual(
      manifestViolations({
        entries,
        manifest: { dependencies: { pg: "8.22.0" } },
        path: "scripts/selfhost/package.json",
        useCatalogReferences: false,
      }),
      [],
    );
  });

  it("rejects override drift for a catalog-owned dependency", () => {
    const violations = manifestViolations({
      entries,
      manifest: { overrides: { hono: "4.13.11" } },
      path: "package.json",
      useCatalogReferences: true,
    });

    assert.equal(violations.length, 1);
    assert.match(
      violations[0],
      /package\.json: overrides\.hono declares "4\.13\.11"; use catalog: from catalog\.hono \(4\.13\.16\)/,
    );
  });

  it("accepts a deliberate alternate version sourced from a named catalog", () => {
    assert.deepEqual(
      manifestViolations({
        entries,
        manifest: { devDependencies: { typescript: "catalog:typescript5" } },
        path: "packages/contracts/package.json",
        useCatalogReferences: true,
      }),
      [],
    );
  });

  it("rejects the same alternate version when written outside the catalog", () => {
    const violations = manifestViolations({
      entries,
      manifest: { devDependencies: { typescript: "5.9.3" } },
      path: "packages/contracts/package.json",
      useCatalogReferences: true,
    });

    assert.equal(violations.length, 1);
    assert.match(violations[0], /use catalog: from catalog\.typescript \(\^7\.0\.2\)/);
    assert.match(
      violations[0],
      /or catalog:typescript5 from catalogs\.typescript5\.typescript \(5\.9\.3\)/,
    );
  });

  it("extracts package names from versioned and nested override keys", () => {
    assert.equal(overridePackageName("zod@^4"), "zod");
    assert.equal(overridePackageName("@types/node@*"), "@types/node");
    assert.equal(overridePackageName("@types/pg>@types/node"), "@types/node");
    assert.equal(overridePackageName("hono"), "hono");
    assert.deepEqual(overrideDeclarations({ "@types/pg": { "@types/node": "catalog:" } }), [
      { actual: "catalog:", key: "@types/pg>@types/node", name: "@types/node" },
    ]);
  });

  it("keeps the test runner packages on the vitest bundled by vite-plus", () => {
    assert.deepEqual(
      testRunnerViolations({ "@vitest/coverage-v8": "5.1.2", vitest: "5.1.1" }, "5.1.1"),
      [
        'package.json: catalog.@vitest/coverage-v8 declares "5.1.2"; use 5.1.1, the vitest bundled by vite-plus',
      ],
    );
    assert.deepEqual(
      testRunnerViolations({ "@vitest/coverage-v8": "5.1.1", vitest: "5.1.1" }, "5.1.1"),
      [],
    );
  });

  it("fails on deliberate drift and passes after the manifest fix", async (context) => {
    const root = await mkdtemp(join(tmpdir(), "catalog-drift-"));
    context.after(() => rm(root, { force: true, recursive: true }));
    await mkdir(join(root, "packages/api"), { recursive: true });
    await mkdir(join(root, "scripts/selfhost"), { recursive: true });
    const rootManifest = {
      name: "fixture",
      workspaces: ["packages/*"],
      catalog: { zod: "4.6.7" },
    };
    const write = async (path, value) => {
      await writeFile(join(root, path), `${JSON.stringify(value, null, 2)}\n`);
    };
    await write("package.json", rootManifest);
    await write("scripts/selfhost/package.json", {
      dependencies: { zod: "^4.6.7" },
    });

    await write("packages/api/package.json", {
      name: "api",
      dependencies: { zod: "4.6.6" },
    });
    const drifted = catalogDrift(root);
    assert.equal(drifted.length, 2);
    assert.match(drifted[0], /packages\/api\/package\.json: dependencies\.zod/);
    assert.match(drifted[1], /scripts\/selfhost\/package\.json: dependencies\.zod/);

    await write("packages/api/package.json", {
      name: "api",
      dependencies: { zod: "catalog:" },
    });
    await write("scripts/selfhost/package.json", {
      dependencies: { zod: "4.6.7" },
    });
    assert.deepEqual(catalogDrift(root), []);
  });
});
