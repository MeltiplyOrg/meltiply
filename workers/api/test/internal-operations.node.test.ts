import { readFileSync } from "node:fs";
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
    expect(specification).not.toContain("/operator/v1");
    expect(specification).not.toContain("/flows/");
  });

  it("leave no handwritten validation in the migrated route files", () => {
    for (const file of ["reporting-routes", "operator-routes", "flow-observability"]) {
      const source = read(`../src/${file}.ts`);

      expect(source, file).not.toMatch(/from "\.\/validation"/);
      expect(source, file).not.toMatch(/\b(jsonBody|onlyKeys|isUuid|parseOperatorResolution)\b/);
    }
  });
});
