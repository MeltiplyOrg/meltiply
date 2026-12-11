import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { getFlowGraph, getFlowRun, listFlowRuns, listFlowSteps } from "../src/contract/flows";
import { routeFamilies } from "../src/contract/families";
import { resolveOperatorDistribution } from "../src/contract/operator";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const internal = [
  resolveOperatorDistribution,
  getFlowGraph,
  listFlowRuns,
  getFlowRun,
  listFlowSteps,
];

describe("internal operations", () => {
  it("are validated by schemas yet stay out of the public contract", () => {
    const specification = read("../../../packages/contracts/openapi.yaml");
    const published = routeFamilies.flatMap(({ operations }) =>
      operations.map(({ operationId }) => operationId),
    );

    for (const { operationId, path } of internal) {
      expect(published).not.toContain(operationId);
      expect(specification).not.toContain(operationId);
      expect(specification).not.toMatch(new RegExp(`^ {2}${path.replace(/[{}]/g, "\\$&")}:`, "m"));
    }
    expect(specification).not.toContain("/operator/v1/distributions/");
    expect(specification).not.toContain("/flows/");
  });

  it("leave no handwritten validation module or legacy imports in workers/api/src", () => {
    expect(existsSync(fileURLToPath(new URL("../src/validation.ts", import.meta.url)))).toBe(false);
    const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
    const sourceFiles: string[] = [];
    const stack = [srcRoot];
    while (stack.length > 0) {
      const directory = stack.pop();
      if (!directory) continue;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) stack.push(fullPath);
        else if (entry.name.endsWith(".ts")) sourceFiles.push(fullPath);
      }
    }
    for (const fullPath of sourceFiles) {
      expect(readFileSync(fullPath, "utf8"), fullPath).not.toMatch(/from "\.\.?\/validation"/);
    }
    for (const file of ["reporting-routes", "operator-routes", "flow-observability"]) {
      const source = read(`../src/${file}.ts`);

      expect(source, file).not.toMatch(/\b(jsonBody|onlyKeys|isUuid|parseOperatorResolution)\b/);
    }
  });
});
