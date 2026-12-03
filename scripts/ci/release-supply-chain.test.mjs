import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const release = readFileSync(resolve(root, ".github/workflows/selfhost.yml"), "utf8");
const imageCi = readFileSync(resolve(root, ".github/workflows/selfhost-ci.yml"), "utf8");
const operatorDocs = readFileSync(resolve(root, "docs/self-hosting.md"), "utf8");
const evidenceVerification = readFileSync(
  resolve(root, "scripts/ci/verify-image-evidence.sh"),
  "utf8",
);

test("release publication is gated by lockfile and image vulnerability scans", () => {
  assert.match(imageCi, /fail-on-vulnerabilities:[\s\S]*type: boolean[\s\S]*default: false/u);
  assert.match(imageCi, /--format cyclonedx[\s\S]*--severity HIGH,CRITICAL --exit-code 2/u);
  assert.match(
    imageCi,
    /selfhost-scan-\$\{\{ matrix\.image\.component \}\}-\$\{\{ matrix\.platform\.arch \}\}/u,
  );
  assert.match(
    release,
    /fail-on-vulnerabilities: \$\{\{ github\.event_name == 'release' \|\| inputs\.publish == true \}\}/u,
  );
  assert.match(release, /node scripts\/ci\/vulnerability-scan\.mjs --gate/u);
});

test("images and indexes are signed, attested, and verified before release tags", () => {
  for (const job of ["attest-image", "attest-index"]) {
    assert.match(release, new RegExp(`${job}:[\\s\\S]*cosign sign --yes`, "u"));
  }
  assert.equal(
    (release.match(/uses: actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6/gu) ?? [])
      .length,
    4,
  );
  assert.match(release, /preflight-image:[\s\S]*verify-image-evidence\.sh/u);
  assert.match(release, /preflight-index:[\s\S]*verify-image-evidence\.sh/u);
  assert.match(evidenceVerification, /cosign verify "\$reference"/u);
  assert.match(evidenceVerification, /--predicate-type https:\/\/cyclonedx\.org\/bom/u);
  assert.match(evidenceVerification, /test -s "\$sbom"/u);
  assert.match(release, /indexes:[\s\S]*needs: preflight-image/u);
  assert.match(release, /release-tags:[\s\S]*needs: preflight-index/u);
  assert.match(release, /published_digest" != "\$signed_digest/u);
  assert.match(release, /"\$image@\$amd64_digest" "\$image@\$arm64_digest"/u);
});

test("jobs using repository verification scripts check out the release revision", () => {
  for (const job of ["attest-image", "preflight-image", "attest-index", "preflight-index"]) {
    const start = release.indexOf(`  ${job}:`);
    const remainder = release.slice(start + 1);
    const nextJob = remainder.search(/\n  [a-z0-9-]+:/u);
    const section = nextJob === -1 ? remainder : remainder.slice(0, nextJob);
    assert.match(section, /uses: actions\/checkout@d23441a48e516b6c34aea4fa41551a30e30af803/u, job);
  }
});

test("gh release commands name their repository instead of relying on a checkout", () => {
  const jobs = release.split(/\n(?= {2}[a-z0-9-]+:\n)/u);
  for (const job of jobs.filter((section) => section.includes("gh release "))) {
    assert.match(job, /actions\/checkout@|GH_REPO: \$\{\{ github\.repository \}\}/u);
  }
});

test("documented SBOM extraction decodes the Cosign DSSE envelope", () => {
  assert.match(operatorDocs, /jq -s '\.\[-1\]\.payload \| @base64d \| fromjson \| \.predicate'/u);
});

test("release assets carry combined CycloneDX SBOMs and provenance", () => {
  assert.match(release, /combine-cyclonedx\.mjs/u);
  assert.match(
    release,
    /gh release upload "\$RELEASE_TAG" artifacts\/release-sboms\/\*\.cdx\.json artifacts\/release-provenance\/\*\.sigstore\.json --clobber/u,
  );
  assert.match(release, /id: provenance/u);
  assert.match(release, /steps\.provenance\.outputs\.bundle-path/u);
  assert.match(
    release,
    /combined-sbom-\$\{\{ matrix\.component \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/u,
  );
});
