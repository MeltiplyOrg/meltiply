import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

export function catalogEntries(rootManifest) {
  const entries = new Map();
  const add = (name, version, reference, catalogEntry) => {
    if (!entries.has(name)) entries.set(name, []);
    entries.get(name).push({ catalogEntry, reference, version });
  };
  for (const [name, version] of Object.entries(rootManifest.catalog ?? {})) {
    add(name, version, "catalog:", `catalog.${name}`);
  }
  for (const [catalogName, catalog] of Object.entries(rootManifest.catalogs ?? {})) {
    for (const [name, version] of Object.entries(catalog)) {
      add(name, version, `catalog:${catalogName}`, `catalogs.${catalogName}.${name}`);
    }
  }
  return entries;
}

export function overridePackageName(key) {
  const target = key.includes(">") ? key.slice(key.lastIndexOf(">") + 1) : key;
  const versionSeparator = target.lastIndexOf("@");
  if (versionSeparator <= 0) return target;
  if (target.startsWith("@") && versionSeparator <= target.indexOf("/")) return target;
  return target.slice(0, versionSeparator);
}

export function overrideDeclarations(overrides, parentKey) {
  return Object.entries(overrides).flatMap(([key, actual]) => {
    const path = parentKey ? `${parentKey}>${key}` : key;
    if (typeof actual === "string") {
      const name =
        key === "." && parentKey ? overridePackageName(parentKey) : overridePackageName(key);
      return [{ actual, key: path, name }];
    }
    if (actual && typeof actual === "object" && !Array.isArray(actual)) {
      return overrideDeclarations(actual, path);
    }
    return [];
  });
}

function expectation(candidates, useCatalogReferences) {
  return candidates
    .map((candidate) =>
      useCatalogReferences
        ? `${candidate.reference} from ${candidate.catalogEntry} (${candidate.version})`
        : `${candidate.version} from ${candidate.catalogEntry}`,
    )
    .join(" or ");
}

function violation(path, section, name, actual, candidates, useCatalogReferences) {
  return `${path}: ${section}.${name} declares ${JSON.stringify(actual)}; use ${expectation(candidates, useCatalogReferences)}`;
}

export function manifestViolations({ entries, manifest, path, useCatalogReferences }) {
  const violations = [];
  for (const section of dependencySections) {
    for (const [name, actual] of Object.entries(manifest[section] ?? {})) {
      const candidates = entries.get(name);
      if (!candidates) continue;
      const valid = useCatalogReferences
        ? candidates.some((candidate) => candidate.reference === actual)
        : candidates.some((candidate) => candidate.version === actual);
      if (!valid) {
        violations.push(violation(path, section, name, actual, candidates, useCatalogReferences));
      }
    }
  }
  for (const { actual, key, name } of overrideDeclarations(manifest.overrides ?? {})) {
    const candidates = entries.get(name);
    if (!candidates) continue;
    const valid = useCatalogReferences
      ? candidates.some((candidate) => candidate.reference === actual)
      : candidates.some((candidate) => candidate.version === actual);
    if (!valid) {
      violations.push(violation(path, "overrides", key, actual, candidates, useCatalogReferences));
    }
  }
  return violations;
}

function readManifest(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function workspaceManifestPaths(root, rootManifest) {
  const workspacePatterns = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : (rootManifest.workspaces?.packages ?? []);
  const paths = workspacePatterns.flatMap((pattern) =>
    globSync(`${pattern}/package.json`, {
      cwd: root,
      exclude: ["**/node_modules/**"],
    }),
  );
  return [...new Set(["package.json", ...paths])].sort();
}

export function catalogDrift(root = repositoryRoot) {
  const rootManifestPath = join(root, "package.json");
  const rootManifest = readManifest(rootManifestPath);
  const entries = catalogEntries(rootManifest);
  const violations = [];
  for (const path of workspaceManifestPaths(root, rootManifest)) {
    violations.push(
      ...manifestViolations({
        entries,
        manifest: readManifest(join(root, path)),
        path,
        useCatalogReferences: true,
      }),
    );
  }
  const selfhostPath = join("scripts", "selfhost", "package.json");
  violations.push(
    ...manifestViolations({
      entries,
      manifest: readManifest(join(root, selfhostPath)),
      path: selfhostPath,
      useCatalogReferences: false,
    }),
  );
  return violations.map((entry) => entry.replaceAll(`${root}/`, "")).sort();
}

function main() {
  const violations = catalogDrift();
  if (violations.length > 0) {
    console.error(`catalog dependency drift detected:\n${violations.join("\n")}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
