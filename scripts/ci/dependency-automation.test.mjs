import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const config = readFileSync(resolve(root, ".github/dependabot.yml"), "utf8");
const renovate = JSON.parse(readFileSync(resolve(root, ".github/renovate.json"), "utf8"));

function dependabotUpdateBlocks(config) {
  return config
    .split(/\n(?= {2}- package-ecosystem: )/u)
    .filter((block) => block.startsWith("  - package-ecosystem: "));
}

function ecosystemValue(block) {
  return block.match(/^ {2}- package-ecosystem: (?<value>.+)$/mu)?.groups?.value;
}

function directoryValue(block) {
  return block.match(/^ {4}directory: (?<value>.+)$/mu)?.groups?.value;
}

function actionReferences(content) {
  return content
    .split("\n")
    .map((line, index) => {
      const match = line.match(/^\s*-?\s*uses:\s*(?<target>[^\s#]+)(?<comment>\s*#.*)?$/u);
      if (!match) return undefined;
      return {
        comment: match.groups?.comment ?? "",
        line: index + 1,
        target: match.groups?.target,
      };
    })
    .filter((reference) => reference !== undefined);
}

function validateActionPinning(files) {
  const violations = [];
  for (const file of files) {
    for (const reference of actionReferences(file.content)) {
      if (reference.target.startsWith("./")) continue;
      if (!/@[0-9a-f]{40}$/u.test(reference.target)) {
        violations.push(
          `${file.name}:${reference.line} pin ${reference.target} by full commit SHA`,
        );
      }
      if (!/^\s*# v\d+\.\d+\.\d+\s*$/u.test(reference.comment)) {
        violations.push(
          `${file.name}:${reference.line} keep the exact version comment for Dependabot`,
        );
      }
    }
  }
  return violations;
}

function validateDependabotAutomation(config) {
  const blocks = dependabotUpdateBlocks(config);
  const bun = blocks.find((block) => ecosystemValue(block) === "bun");
  assert.ok(bun, "configure package-ecosystem: bun for the root Bun workspace");
  assert.equal(directoryValue(bun), '"/"', "the Bun workspace update must use the repository root");

  const npmBlocks = blocks.filter((block) => ecosystemValue(block) === "npm");
  assert.deepEqual(
    npmBlocks.map((block) => directoryValue(block)),
    ['"/scripts/selfhost"'],
    "npm updates must target only the self-host runtime lockfile",
  );

  const actions = blocks.find((block) => ecosystemValue(block) === "github-actions");
  assert.ok(actions, "configure package-ecosystem: github-actions for SHA-pinned actions");
  assert.match(
    actions,
    /^ {4}directories:\n {6}- "\/"\n {6}- "\/\.github\/actions\/\*"$/mu,
    "GitHub Actions updates must cover the workflows and every composite action",
  );

  for (const block of blocks) {
    const ecosystem = ecosystemValue(block);
    assert.match(
      block,
      /^ {4}schedule:\n {6}interval: weekly$/mu,
      `${ecosystem} must use weekly version updates`,
    );
    assert.match(
      block,
      /^ {4}cooldown:\n {6}default-days: 3$/mu,
      `${ecosystem} must keep the three-day release cooldown`,
    );
    assert.match(
      block,
      /^ {6}routine:\n {8}applies-to: version-updates\n {8}patterns:\n {10}- "\*"\n {8}update-types:\n {10}- minor\n {10}- patch$/mu,
      `${ecosystem} must group only minor and patch version updates`,
    );
  }
}

function validateRenovateSecurityAutomation(config) {
  assert.ok(
    config.extends?.includes("security:only-security-updates"),
    "Renovate must remain scoped to security updates",
  );
  assert.deepEqual(
    config.enabledManagers,
    ["bun", "npm", "github-actions", "docker-compose", "terraform"],
    "Renovate security coverage must match Dependabot's routine ecosystems",
  );
  assert.equal(config.osvVulnerabilityAlerts, true, "Renovate must use OSV vulnerability data");
  assert.equal(
    config.vulnerabilityAlerts?.enabled,
    true,
    "Renovate security updates must stay enabled",
  );
  assert.equal(
    config.vulnerabilityAlerts?.prCreation,
    "immediate",
    "Renovate security updates must not wait for routine branch checks",
  );
  assert.equal(
    config.vulnerabilityAlerts?.minimumReleaseAge,
    null,
    "Renovate security updates must bypass the routine release-age delay",
  );
  assert.deepEqual(
    config.vulnerabilityAlerts?.labels,
    ["dependencies", "security"],
    "Renovate security updates must be visible as security PRs",
  );
}

test("dependency automation uses native Bun and scoped npm update ownership", () => {
  validateDependabotAutomation(config);
});

test("Renovate is configured for immediate security-only updates", () => {
  validateRenovateSecurityAutomation(renovate);
});

test("Renovate security updates reject a routine release-age delay", () => {
  const broken = structuredClone(renovate);
  broken.vulnerabilityAlerts.minimumReleaseAge = "3 days";
  assert.throws(
    () => validateRenovateSecurityAutomation(broken),
    /Renovate security updates must bypass the routine release-age delay/u,
  );
});

test("dependency automation rejects npm ownership of the Bun workspace", () => {
  const broken = config.replace("package-ecosystem: bun", "package-ecosystem: npm");
  assert.throws(
    () => validateDependabotAutomation(broken),
    /configure package-ecosystem: bun for the root Bun workspace/u,
  );
});

test("dependency automation rejects unwatched composite actions", () => {
  const broken = config.replace('\n      - "/.github/actions/*"', "");
  assert.throws(
    () => validateDependabotAutomation(broken),
    /GitHub Actions updates must cover the workflows and every composite action/u,
  );
});

test("external workflow actions are SHA-pinned with automated update coverage", () => {
  const workflowFiles = readdirSync(join(root, ".github/workflows"))
    .filter((name) => name.endsWith(".yml"))
    .map((name) => ({
      content: readFileSync(join(root, ".github/workflows", name), "utf8"),
      name: `.github/workflows/${name}`,
    }));
  const compositeFiles = readdirSync(join(root, ".github/actions")).map((name) => ({
    content: readFileSync(join(root, ".github/actions", name, "action.yml"), "utf8"),
    name: `.github/actions/${name}/action.yml`,
  }));
  assert.deepEqual(validateActionPinning([...workflowFiles, ...compositeFiles]), []);
});

test("action pinning rejects floating and uncommented references", () => {
  const file = {
    content: [
      "steps:",
      "  - uses: actions/checkout@v6",
      "  - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38",
      "  - uses: ./.github/actions/install-workspace",
    ].join("\n"),
    name: "fixture.yml",
  };
  assert.deepEqual(validateActionPinning([file]), [
    "fixture.yml:2 pin actions/checkout@v6 by full commit SHA",
    "fixture.yml:2 keep the exact version comment for Dependabot",
    "fixture.yml:3 keep the exact version comment for Dependabot",
  ]);
});
