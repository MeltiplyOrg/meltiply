import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const dependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const exactVersionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const alchemyPackagePattern = /^(?:alchemy|@alchemy\.run\/[^/]+)$/;

export function alchemyVersionEntries(manifest, file = "package.json") {
  const entries = [];
  const collect = (section, values) => {
    for (const [name, spec] of Object.entries(values ?? {})) {
      if (alchemyPackagePattern.test(name) && typeof spec === "string") {
        entries.push({ file, section, name, spec });
      }
    }
  };
  for (const section of dependencySections) collect(section, manifest[section]);
  collect("catalog", manifest.catalog);
  for (const [catalogName, catalog] of Object.entries(manifest.catalogs ?? {})) {
    collect(`catalogs.${catalogName}`, catalog);
  }
  collect("overrides", manifest.overrides);
  return entries;
}

export function findAlchemyPinViolations(manifests) {
  const entries = manifests.flatMap(({ file, manifest }) => alchemyVersionEntries(manifest, file));
  const violations = [];
  if (entries.length === 0) {
    violations.push("no alchemy or @alchemy.run/* dependency is declared");
    return violations;
  }
  for (const entry of entries) {
    if (!exactVersionPattern.test(entry.spec)) {
      violations.push(
        `${entry.file}: ${entry.section}.${entry.name} uses ${JSON.stringify(entry.spec)}; use one exact semver version`,
      );
    }
  }
  const versions = [...new Set(entries.map((entry) => entry.spec))].sort((left, right) =>
    left.localeCompare(right),
  );
  if (versions.length > 1) {
    violations.push(
      `alchemy package versions diverge: ${versions
        .map(
          (version) =>
            `${version} (${entries
              .filter((entry) => entry.spec === version)
              .map((entry) => `${entry.file}:${entry.name}`)
              .join(", ")})`,
        )
        .join("; ")}`,
    );
  }
  return violations;
}

const skippedDirectories = new Set([
  ".agents",
  ".alchemy",
  ".astro",
  ".claude",
  ".git",
  ".wrangler",
  "artifacts",
  "coverage",
  "dist",
  "generated",
  "node_modules",
  "playwright-report",
  "test-results",
]);

export function collectPackageManifests(root) {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory)) {
      if (skippedDirectories.has(entry)) continue;
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        visit(path);
      } else if (entry === "package.json") {
        files.push(path);
      }
    }
  };
  visit(root);
  return files.map((file) => ({
    file: relative(root, file),
    manifest: JSON.parse(readFileSync(file, "utf8")),
  }));
}

export function checkAlchemyPins(root) {
  return findAlchemyPinViolations(collectPackageManifests(root));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const violations = checkAlchemyPins(process.cwd());
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    process.exit(1);
  }
  console.log("Alchemy package pins passed");
}
