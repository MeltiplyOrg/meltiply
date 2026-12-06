import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import YAML from "yaml";
import { z } from "zod";

import { applyDrift, contractDrift } from "../scripts/openapi-routes";
import { assetRoutes } from "../src/contract/assets";
import { brandProfileRoutes, getBrandProfile } from "../src/contract/brand-profiles";
import { completePlatformOAuth, platformRoutes } from "../src/contract/platforms";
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

const drifted = (families: readonly RouteFamily[], document = specification) =>
  contractDrift(document, families).map(({ section, name }) => `${section} ${name}`);

describe("route schemas and openapi.yaml", () => {
  it("agree for every migrated route family", () => {
    expect(contractDrift(specification)).toEqual([]);
  });

  it("reports an edited constraint and writes back only that node", () => {
    const edited = specification.replace("maxLength: 280", "maxLength: 281");
    expect(drifted([brandProfileRoutes], edited)).toEqual(["schemas BrandProfile"]);

    const written = applyDrift(edited, contractDrift(edited));
    expect(contractDrift(written)).toEqual([]);
    expect(YAML.parse(written)).toEqual(YAML.parse(specification));
  });

  it("adds nodes the specification does not have yet", () => {
    expect(drifted([changed])).toEqual([
      "paths /brand-profiles/{profile_id}/summary",
      "schemas BrandProfileSummary",
    ]);
    const written = applyDrift(specification, contractDrift(specification, [changed]));
    expect(contractDrift(written, [changed])).toEqual([]);
  });

  it("reports a committed path the family no longer declares", () => {
    const written = applyDrift(specification, contractDrift(specification, [changed]));
    expect(drifted([brandProfileRoutes], written)).toEqual([
      "paths /brand-profiles/{profile_id}/summary",
    ]);
  });

  it("reports edited asset constraints and stray paths across additional prefixes", () => {
    const edited = specification.replace("minItems: 2", "minItems: 3");
    expect(drifted([assetRoutes], edited)).toEqual(["schemas CompleteUploadRequest"]);

    const written = applyDrift(edited, contractDrift(edited));
    expect(contractDrift(written)).toEqual([]);
    expect(YAML.parse(written)).toEqual(YAML.parse(specification));

    const extraPath = specification.replace(
      "  /asset-upload-sessions:\n",
      "  /asset-upload-sessions/extra:\n    get:\n      responses:\n        '200':\n          description: Extra.\n  /asset-upload-sessions:\n",
    );
    expect(drifted([assetRoutes], extraPath)).toEqual(["paths /asset-upload-sessions/extra"]);
  });

  it("reports edited platform constraints, redirects, and public operations", () => {
    const secured = specification.replace(
      "      operationId: completePlatformOAuth\n      security: []\n",
      "      operationId: completePlatformOAuth\n",
    );
    expect(drifted([platformRoutes], secured)).toEqual(["paths /platforms/{platform}/callback"]);

    const unredirected = specification.replace('        "307":\n', '        "308":\n');
    expect(drifted([platformRoutes], unredirected)).toEqual([
      "paths /platforms/{platform}/connect",
    ]);

    const stateless = specification.replace(
      "        - name: state\n          in: query\n          required: true\n",
      "        - name: state\n          in: query\n          required: false\n",
    );
    expect(drifted([platformRoutes], stateless)).toEqual(["paths /platforms/{platform}/callback"]);

    const extraPath = specification.replace(
      "  /oauth-selections/{selection_id}:\n",
      "  /oauth-selections/extra:\n    get:\n      responses:\n        '200':\n          description: Extra.\n  /oauth-selections/{selection_id}:\n",
    );
    expect(drifted([platformRoutes], extraPath)).toEqual(["paths /oauth-selections/extra"]);
  });

  it("drops the workspace header only from paths whose operations are all public", () => {
    const operations = platformRoutes.operations.filter(
      ({ path }) => path === completePlatformOAuth.path,
    );
    expect(operations).toEqual([completePlatformOAuth]);
    const mixed: RouteFamily = {
      ...platformRoutes,
      operations: [{ ...completePlatformOAuth, public: false }],
    };
    expect(drifted([mixed])).toContain("paths /platforms/{platform}/callback");
  });
});
