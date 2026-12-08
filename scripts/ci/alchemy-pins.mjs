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
const versionedAlchemyPattern = /^((?:alchemy|@alchemy\.run\/[^/@]+))@./;
const rangeRightSidePattern = /^(?:=|v?\d+(?:\.\d+)?(?:[-+.\s]|$))/;
const objectStringTag = "[object String]";

const isString = (value) => Object.prototype.toString.call(value) === objectStringTag;
const isPlainObject = (value) => Object.prototype.toString.call(value) === "[object Object]";
const segmentHasVersionSelector = (segment) => {
  const trimmed = segment.trimStart();
  const atIndex = trimmed.indexOf("@", trimmed.startsWith("@") ? 1 : 0);
  return atIndex > 0;
};
const overrideLeaf = (key) => {
  const parts = key.split(">");
  let current = parts[0] ?? "";
  for (let index = 1; index < parts.length; index += 1) {
    const next = parts[index];
    const nextTrimmed = next.trimStart();
    const isRangeComparator =
      nextTrimmed.startsWith("=") ||
      (segmentHasVersionSelector(current) && rangeRightSidePattern.test(nextTrimmed));
    current = isRangeComparator ? `${current}>${next}` : next;
  }
  return current.trim();
};
const overridePackageName = (key) => {
  const leaf = overrideLeaf(key);
  if (alchemyPackagePattern.test(leaf)) return leaf;
  return leaf.match(versionedAlchemyPattern)?.[1];
};

export function alchemyVersionEntries(manifest, file = "package.json") {
  const entries = [];
  const push = (section, name, spec) => entries.push({ file, section, name, spec });
  const collect = (section, values) => {
    for (const [name, spec] of Object.entries(values ?? {})) {
      if (alchemyPackagePattern.test(name)) push(section, name, spec);
    }
  };
  const collectOverrides = (values, path, inheritedPackage) => {
    for (const [key, value] of Object.entries(values ?? {})) {
      const directPackage = overridePackageName(key);
      const packageName = key === "." ? inheritedPackage : directPackage;
      if (isString(value)) {
        if (packageName !== undefined) push(`overrides.${path}${key}`, packageName, value);
      } else if (isPlainObject(value)) {
        collectOverrides(value, `${path}${key}.`, packageName ?? inheritedPackage);
      } else if (packageName !== undefined) {
        push(`overrides.${path}${key}`, packageName, value);
      }
    }
  };
  for (const section of dependencySections) collect(section, manifest[section]);
  collect("catalog", manifest.catalog);
  for (const [catalogName, catalog] of Object.entries(manifest.catalogs ?? {})) {
    collect(`catalogs.${catalogName}`, catalog);
  }
  collectOverrides(manifest.overrides, "", undefined);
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
    if (!isString(entry.spec)) {
      violations.push(
        `${entry.file}: ${entry.section}.${entry.name} uses a non-string spec; use one exact semver version`,
      );
    } else if (!exactVersionPattern.test(entry.spec)) {
      violations.push(
        `${entry.file}: ${entry.section}.${entry.name} uses ${JSON.stringify(entry.spec)}; use one exact semver version`,
      );
    }
  }
  const versions = [
    ...new Set(
      entries
        .filter((entry) => isString(entry.spec) && exactVersionPattern.test(entry.spec))
        .map((entry) => entry.spec),
    ),
  ].sort((left, right) => left.localeCompare(right));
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
