import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkNoWranglerOrTerraform, guardMessage } from "./no-wrangler-terraform.mjs";

async function fixture(files) {
  const root = await mkdtemp(path.join(tmpdir(), "no-wrangler-terraform-"));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

test("guard passes on a clean Alchemy-only tree", async () => {
  const root = await fixture({
    "alchemy.run.ts": "export default {};\n",
    "infra/alchemy/stack.ts": "export {};\n",
    "package.json": JSON.stringify({ devDependencies: { alchemy: "2.0.0-beta.88" } }),
    "node_modules/wrangler/index.js": "transitive tooling is not configuration\n",
    "dist/client/wrangler.json": "{}\n",
    "docs/alchemy.md": "Managed infrastructure uses Alchemy, not wrangler or Terraform.\n",
  });
  try {
    assert.deepEqual(checkNoWranglerOrTerraform(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("guard fails when a Wrangler config is reintroduced", async () => {
  const root = await fixture({
    "workers/api/wrangler.jsonc": "{}\n",
    "frontend/app/wrangler.ui-preview.jsonc": "{}\n",
  });
  try {
    const failures = checkNoWranglerOrTerraform(root);
    assert.equal(failures.length, 2);
    for (const failure of failures) assert.match(failure, /Alchemy stack/);
    assert.ok(failures[0].includes(guardMessage.split(".")[0]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("guard fails when Terraform configuration is reintroduced", async () => {
  const root = await fixture({
    "infra/cloudflare/main.tf": "resource {}\n",
    "infra/cloudflare/backend.hcl": 'address = ""\n',
    "infra/cloudflare/terraform.tfstate": "{}\n",
  });
  try {
    const failures = checkNoWranglerOrTerraform(root);
    assert.equal(failures.length, 3);
    for (const failure of failures) assert.match(failure, /infra\/alchemy/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("guard fails on JSON-form Terraform variable and config filenames", async () => {
  const root = await fixture({
    "infra/cloudflare/terraform.tfvars.json": "{}\n",
    "infra/cloudflare/main.tf.json": "{}\n",
  });
  try {
    const failures = checkNoWranglerOrTerraform(root);
    assert.equal(failures.length, 2, failures.join("\n"));
    for (const failure of failures) assert.match(failure, /infra\/alchemy/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("guard fails when a Wrangler config hides behind a symlinked directory", async () => {
  const root = await fixture({
    "alchemy.run.ts": "export default {};\n",
  });
  const outside = await mkdtemp(path.join(tmpdir(), "no-wrangler-terraform-outside-"));
  try {
    await writeFile(path.join(outside, "wrangler.jsonc"), "{}\n");
    await symlink(outside, path.join(root, "linked"), "dir");
    const failures = checkNoWranglerOrTerraform(root);
    assert.equal(failures.length, 1, failures.join("\n"));
    assert.match(failures[0], /linked[/\\]wrangler\.jsonc/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("guard fails when wrangler returns through package overrides", async () => {
  for (const manifest of [
    { overrides: { wrangler: "4.170.0" } },
    { pnpm: { overrides: { wrangler: "4.170.0" } } },
    { overrides: { "some-package": { wrangler: "4.170.0" } } },
  ]) {
    const root = await fixture({ "package.json": JSON.stringify(manifest) });
    try {
      const failures = checkNoWranglerOrTerraform(root);
      assert.equal(failures.length, 1, failures.join("\n"));
      assert.match(failures[0], /declares the wrangler dependency/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("guard fails when the wrangler dependency is declared again", async () => {
  const root = await fixture({
    "package.json": JSON.stringify({ devDependencies: { wrangler: "4.170.0" } }),
  });
  try {
    const failures = checkNoWranglerOrTerraform(root);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /declares the wrangler dependency/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
