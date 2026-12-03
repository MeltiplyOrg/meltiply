import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stalePatches } from "./patched-dependencies.mjs";

const manifest = { patchedDependencies: { "linter@0.1.0": "patches/linter.patch" } };
const lock = (version) => ({ packages: { linter: [`linter@${version}`] } });

describe("patched dependencies", () => {
  it("rejects an upgrade that leaves a patch behind", () => {
    assert.deepEqual(stalePatches(manifest, lock("0.2.0")), [
      "patches/linter.patch no longer applies because linter@0.1.0 is not installed; keep that exact version or port the patch",
    ]);
  });

  it("accepts the patched version", () => {
    assert.deepEqual(stalePatches(manifest, lock("0.1.0")), []);
  });
});
