#!/usr/bin/env node

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildAlchemyReleaseInput,
  deployAlchemyRelease,
  loadAlchemyReleaseSpec,
  migrateAlchemyRelease,
  preflightAlchemyRelease,
  revalidateAlchemyPlan,
  runAlchemyPlan,
  smokeAlchemyRelease,
  writeApprovalEvidence,
} from "./alchemy-release.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function parse(argv) {
  const [command, ...rest] = argv;
  const values = new Map();
  const booleans = new Set();
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (!argument.startsWith("--")) throw new TypeError(`unexpected argument: ${argument}`);
    const name = argument.slice(2);
    if (new Set(["adopt-existing", "help", "offline", "apply"]).has(name)) {
      booleans.add(name);
      continue;
    }
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) throw new TypeError(`${argument} requires a value`);
    if (values.has(name)) throw new TypeError(`${argument} may be specified only once`);
    values.set(name, value);
    index += 1;
  }
  return { booleans, command, values };
}

const required = (values, name) => {
  const value =
    values.get(name) ?? process.env[`MELTIPLY_RELEASE_${name.replaceAll("-", "_").toUpperCase()}`];
  if (!value) throw new TypeError(`--${name} is required`);
  return value;
};

const optionalPercentage = (values) => {
  const value = values.get("percentage");
  if (value === undefined) return 100;
  const percentage = Number(value);
  if (![5, 25, 50, 100].includes(percentage))
    throw new TypeError("--percentage must be 5, 25, 50, or 100");
  return percentage;
};

async function main() {
  const { booleans, command, values } = parse(process.argv.slice(2));
  const outDir = path.resolve(
    values.get("out-dir") ?? process.env.MELTIPLY_RELEASE_DIR ?? ".release",
  );
  if (command === "input") {
    const environment = required(values, "environment");
    const gitSha = required(values, "git-sha");
    const input = buildAlchemyReleaseInput({
      adoptExisting: booleans.has("adopt-existing"),
      appUrl: required(values, "app-url"),
      deploymentMode: values.get("deployment-mode") ?? "update",
      environment,
      gitSha,
      neonBranchId: required(values, "neon-branch-id"),
      neonProjectId: required(values, "neon-project-id"),
    });
    const output = path.resolve(values.get("output") ?? path.join(outDir, "release-input.json"));
    await writeFile(output, `${JSON.stringify(input, null, 2)}\n`, { mode: 0o600 });
    console.log(JSON.stringify(input));
    return;
  }

  const inputPath = required(values, "input");
  const spec = await loadAlchemyReleaseSpec(inputPath);
  if (command === "preflight") {
    console.log(
      JSON.stringify(
        await preflightAlchemyRelease({ offline: booleans.has("offline"), repoRoot, spec }),
      ),
    );
    return;
  }
  if (command === "plan") {
    console.log(JSON.stringify(await runAlchemyPlan({ outDir, repoRoot, spec })));
    return;
  }
  const planDigest = required(values, "plan-digest");
  if (command === "approve") {
    if (!booleans.has("apply"))
      throw new TypeError("approve requires --apply inside the protected environment job");
    console.log(JSON.stringify(await writeApprovalEvidence({ outDir, planDigest, spec })));
    return;
  }
  if (command === "revalidate") {
    console.log(
      JSON.stringify(await revalidateAlchemyPlan({ outDir, planDigest, repoRoot, spec })),
    );
    return;
  }
  if (command === "migrate") {
    console.log(
      JSON.stringify(await migrateAlchemyRelease({ outDir, planDigest, repoRoot, spec })),
    );
    return;
  }
  if (command === "deploy") {
    if (!booleans.has("apply")) throw new TypeError("deploy requires --apply");
    console.log(
      JSON.stringify(
        await deployAlchemyRelease({
          confirm: required(values, "confirm"),
          outDir,
          percentage: optionalPercentage(values),
          planDigest,
          repoRoot,
          spec,
        }),
      ),
    );
    return;
  }
  if (command === "smoke") {
    console.log(
      JSON.stringify(
        await smokeAlchemyRelease({ outDir, percentage: optionalPercentage(values), spec }),
      ),
    );
    return;
  }
  throw new TypeError(
    "usage: release.mjs <input|preflight|plan|approve|revalidate|migrate|deploy|smoke>",
  );
}

await main();
