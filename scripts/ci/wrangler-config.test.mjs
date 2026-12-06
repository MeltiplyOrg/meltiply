import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { wranglerCompatibilityDate } from "../lib/wrangler-config.ts";

test("compatibility date comes from the active property, not a commented one", async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), "meltiply-wrangler-config-"));
  context.after(() => rm(directory, { force: true, recursive: true }));
  const configPath = path.join(directory, "wrangler.jsonc");
  await writeFile(
    configPath,
    `{
  /*
  "compatibility_date": "2000-01-01",
  */
  "name": "fixture", "compatibility_date": "2026-11-29",
}`,
  );

  assert.equal(wranglerCompatibilityDate(configPath), "2026-11-29");
});
