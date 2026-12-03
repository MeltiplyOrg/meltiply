import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import YAML from "yaml";
import { z } from "zod";

import { applyDrift, contractDrift } from "../scripts/openapi-routes";
import { brandProfileRoutes, getBrandProfile } from "../src/contract/brand-profiles";
import type { RouteFamily } from "../src/contract/operation";

const specification = readFileSync(
  fileURLToPath(new URL("../../../packages/contracts/openapi.yaml", import.meta.url)),
  "utf8",
);

const changed: RouteFamily = {
  ...brandProfileRoutes,
  operations: [
    ...brandProfileRoutes.operations,
    {
      ...getBrandProfile,
      operationId: "getBrandProfileSummary",
      path: "/brand-profiles/{profile_id}/summary",
      success: {
        description: "Summary.",
        schema: z.strictObject({ posts: z.number() }).meta({ id: "BrandProfileSummary" }),
      },
    },
  ],
};

const pointers = (families: readonly RouteFamily[], document = specification) =>
  contractDrift(document, families).map((node) => node.pointer.join(" "));

describe("route schemas and openapi.yaml", () => {
  it("agree for every migrated route family", () => {
    expect(contractDrift(specification)).toEqual([]);
  });

  it("reports an edited constraint and writes back only that node", () => {
    const edited = specification.replace("maxLength: 280", "maxLength: 281");
    expect(pointers([brandProfileRoutes], edited)).toEqual(["components schemas BrandProfile"]);

    const written = applyDrift(edited, contractDrift(edited));
    expect(contractDrift(written)).toEqual([]);
    expect(YAML.parse(written)).toEqual(YAML.parse(specification));
  });

  it("adds nodes the specification does not have yet", () => {
    expect(pointers([changed])).toEqual([
      "paths /brand-profiles/{profile_id}/summary",
      "components schemas BrandProfileSummary",
    ]);
    const written = applyDrift(specification, contractDrift(specification, [changed]));
    expect(contractDrift(written, [changed])).toEqual([]);
  });

  it("reports a committed path the family no longer declares", () => {
    const written = applyDrift(specification, contractDrift(specification, [changed]));
    expect(pointers([brandProfileRoutes], written)).toEqual([
      "paths /brand-profiles/{profile_id}/summary",
    ]);
  });
});
