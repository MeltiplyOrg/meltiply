import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const astGrep = path.join(repoRoot, "node_modules", ".bin", "ast-grep");

function scan(ruleFile, fixturePath) {
  try {
    execFileSync(astGrep, ["scan", "--rule", path.join(repoRoot, ruleFile), fixturePath], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { output: "", status: 0 };
  } catch (cause) {
    return {
      output: `${cause.stdout ?? ""}${cause.stderr ?? ""}`,
      status: cause.status ?? 1,
    };
  }
}

const fixtures = mkdtempSync(path.join(tmpdir(), "ast-grep-rules-"));

// Patterns lifted from real past mistakes: unconditional numeric polling
// (perf audit finding 5), all-languages static locale imports (finding 2),
// and unbounded Promise.all fan-out over a bulk-cancel selection.
const badTsx = path.join(fixtures, "bad.tsx");
writeFileSync(
  badTsx,
  [
    'import statusDe from "../locales/de/status.json";',
    'import uiFr from "../locales/fr/ui.json";',
    // Multi-property useQuery shape, as in the pre-fix queries.ts.
    "const query = { queryKey: ['posts'], queryFn: fetchPosts, refetchInterval: 10_000, staleTime: 10_000 };",
    "const single = { refetchInterval: 5_000 };",
    "async function cancelAll(ids: string[]) {",
    "  await Promise.all(ids.map((id) => cancelDistribution.mutateAsync(id)));",
    "}",
    "",
  ].join("\n"),
);

const badTs = path.join(fixtures, "bad.ts");
writeFileSync(
  badTs,
  [
    "const query = { queryKey: ['keys'], queryFn: fetchKeys, staleTime: 1_000, refetchInterval: 5_000 };",
    "async function flushAll(keys: string[]) {",
    "  await Promise.allSettled(keys.map((key) => flush(key)));",
    "}",
    "",
  ].join("\n"),
);

const goodTsx = path.join(fixtures, "good.tsx");
writeFileSync(
  goodTsx,
  [
    'import statusEn from "../locales/en/status.json";',
    'const loadDe = () => import("../locales/de/ui.json");',
    "const query = { queryKey: ['posts'], queryFn: fetchPosts, refetchInterval: (state: { data: unknown }) => (state.data ? 10_000 : false), staleTime: 10_000 };",
    "async function cancelBounded(ids: string[]) {",
    "  for (let i = 0; i < ids.length; i += 4) {",
    "    await Promise.allSettled(ids.slice(i, i + 4).map((id) => cancelDistribution.mutateAsync(id)));",
    "  }",
    "}",
    "",
  ].join("\n"),
);

const goodTs = path.join(fixtures, "good.ts");
writeFileSync(
  goodTs,
  [
    "const query = { queryKey: ['keys'], queryFn: fetchKeys, refetchInterval: (state: { data: unknown }) => (state.data ? 5_000 : false) };",
    "async function flushBounded(keys: string[]) {",
    "  for (let i = 0; i < keys.length; i += 4) {",
    "    await Promise.all(keys.slice(i, i + 4).map((key) => flush(key)));",
    "  }",
    "}",
    "",
  ].join("\n"),
);

const cases = [
  {
    fixture: badTsx,
    rule: "lint/ast-grep/no-numeric-refetch-interval.yml",
    ruleId: "no-numeric-refetch-interval",
  },
  {
    fixture: badTs,
    rule: "lint/ast-grep/no-numeric-refetch-interval-ts.yml",
    ruleId: "no-numeric-refetch-interval-ts",
  },
  {
    fixture: badTsx,
    rule: "lint/ast-grep/no-static-nondefault-locale-import.yml",
    ruleId: "no-static-nondefault-locale-import",
  },
  {
    fixture: badTsx,
    rule: "lint/ast-grep/no-unbounded-promise-all-map.yml",
    ruleId: "no-unbounded-promise-all-map",
  },
  {
    fixture: badTs,
    rule: "lint/ast-grep/no-unbounded-promise-all-map-ts.yml",
    ruleId: "no-unbounded-promise-all-map-ts",
  },
];

for (const { fixture, rule, ruleId } of cases) {
  test(`${ruleId} fails on the past-mistake pattern`, () => {
    const result = scan(rule, fixture);
    assert.notEqual(result.status, 0, `${ruleId} should fail on ${path.basename(fixture)}`);
    assert.match(result.output, new RegExp(`error\\[${ruleId}\\]`));
  });
}

const cleanCases = [
  {
    fixture: goodTsx,
    rule: "lint/ast-grep/no-numeric-refetch-interval.yml",
    ruleId: "no-numeric-refetch-interval",
  },
  {
    fixture: goodTsx,
    rule: "lint/ast-grep/no-static-nondefault-locale-import.yml",
    ruleId: "no-static-nondefault-locale-import",
  },
  {
    fixture: goodTsx,
    rule: "lint/ast-grep/no-unbounded-promise-all-map.yml",
    ruleId: "no-unbounded-promise-all-map",
  },
  {
    fixture: goodTs,
    rule: "lint/ast-grep/no-numeric-refetch-interval-ts.yml",
    ruleId: "no-numeric-refetch-interval-ts",
  },
  {
    fixture: goodTs,
    rule: "lint/ast-grep/no-unbounded-promise-all-map-ts.yml",
    ruleId: "no-unbounded-promise-all-map-ts",
  },
];

for (const { fixture, rule, ruleId } of cleanCases) {
  test(`${ruleId} passes on the bounded/dynamic pattern`, () => {
    const result = scan(rule, fixture);
    assert.equal(
      result.status,
      0,
      `${ruleId} should pass on ${path.basename(fixture)}: ${result.output}`,
    );
  });
}
