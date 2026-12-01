import assert from "node:assert/strict";
import { test } from "node:test";

import { combineCycloneDx } from "./combine-cyclonedx.mjs";

function input(label, rootRef, components, vulnerabilities = []) {
  return {
    bom: {
      $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
      bomFormat: "CycloneDX",
      components,
      dependencies: [
        { dependsOn: components.map((component) => component["bom-ref"]), ref: rootRef },
      ],
      metadata: { component: { "bom-ref": rootRef } },
      specVersion: "1.6",
      vulnerabilities,
    },
    label,
  };
}

test("combined CycloneDX SBOM preserves platform contents and vulnerability affects", () => {
  const openssl = { "bom-ref": "openssl", name: "openssl", type: "library", version: "3" };
  const zod = { "bom-ref": "zod", name: "zod", type: "library", version: "4" };
  const musl = { "bom-ref": "musl", name: "musl", type: "library", version: "1" };
  const bom = combineCycloneDx(
    [
      input(
        "amd64",
        "amd-root",
        [openssl, zod],
        [{ affects: [{ ref: "openssl" }, { ref: "amd-root" }], id: "CVE-1" }],
      ),
      input("arm64", "arm-root", [openssl, musl], [{ affects: [{ ref: "musl" }], id: "CVE-1" }]),
    ],
    { image: "ghcr.io/meltiplyorg/meltiply-runtime", version: "sha-abc" },
  );

  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.6");
  assert.match(bom.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/u);
  assert.equal(bom.metadata.component["bom-ref"], "meltiply:image-index");
  assert.deepEqual(
    bom.components.map((component) => component["bom-ref"]),
    ["amd64:image", "amd64:openssl", "amd64:zod", "arm64:image", "arm64:openssl", "arm64:musl"],
  );
  assert.deepEqual(bom.dependencies[0], {
    dependsOn: ["amd64:image", "arm64:image"],
    ref: "meltiply:image-index",
  });
  assert.deepEqual(bom.vulnerabilities, [
    {
      affects: [{ ref: "amd64:openssl" }, { ref: "amd64:image" }, { ref: "arm64:musl" }],
      id: "CVE-1",
    },
  ]);
});

test("every dependency reference resolves to a combined component or the index", () => {
  const component = { "bom-ref": "package", name: "package", type: "library", version: "1" };
  const bom = combineCycloneDx(
    [input("amd64", "amd-root", [component]), input("arm64", "arm-root", [component])],
    { image: "image", version: "test" },
  );
  const refs = new Set([
    bom.metadata.component["bom-ref"],
    ...bom.components.map((entry) => entry["bom-ref"]),
  ]);
  for (const dependency of bom.dependencies) {
    assert.ok(refs.has(dependency.ref), dependency.ref);
    for (const child of dependency.dependsOn) assert.ok(refs.has(child), child);
  }
});
