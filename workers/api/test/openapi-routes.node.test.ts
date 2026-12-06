import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import YAML from "yaml";
import { z } from "zod";

import { applyDrift, contractDrift, missingOpenApiOperations } from "../scripts/openapi-routes";
import { createApiApp } from "../src/app";
import { analyticsRoutes } from "../src/contract/analytics";
import { assetRoutes } from "../src/contract/assets";
import { brandProfileRoutes, getBrandProfile } from "../src/contract/brand-profiles";
import { calendarRoutes, distributionRoutes } from "../src/contract/distributions";
import { inboxRoutes } from "../src/contract/inbox";
import { completePlatformOAuth, platformRoutes } from "../src/contract/platforms";
import { postRoutes } from "../src/contract/posts";
import { preferencesRoutes } from "../src/contract/preferences";
import { queueRoutes } from "../src/contract/queues";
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

  it("reports edited Post, Distribution, and Calendar operations", () => {
    const families = [postRoutes, distributionRoutes, calendarRoutes];
    expect(drifted(families)).toEqual([]);

    const described = specification.replace(
      "Admin and Editor only. Contains secrets; responses are never cached.",
      "Admin and Editor only.",
    );
    expect(drifted(families, described)).toEqual([
      "paths /distributions/{distribution_id}/broadcast",
    ]);

    const unbounded = specification.replace(
      '          maxItems: 20\n          items:\n            $ref: "#/components/schemas/PostTargetInput"\n    SignedUrlResponse',
      '          minItems: 1\n          maxItems: 20\n          items:\n            $ref: "#/components/schemas/PostTargetInput"\n    SignedUrlResponse',
    );
    expect(drifted(families, unbounded)).toEqual(["schemas SchedulePostRequest"]);

    const written = applyDrift(unbounded, contractDrift(unbounded, families));
    expect(contractDrift(written, families)).toEqual([]);
    expect(YAML.parse(written)).toEqual(YAML.parse(specification));
  });

  it("compares shared query parameters except for an implied required: false", () => {
    const families = [distributionRoutes, calendarRoutes];
    const start = "    Start:\n      name: start\n      in: query\n      required: false\n";
    expect(specification).toContain(start);
    const implied = specification.replace(
      start,
      "    Start:\n      name: start\n      in: query\n",
    );
    expect(drifted(families, implied)).toEqual([]);
    const required = specification.replace(start, start.replace("false", "true"));
    expect(drifted(families, required)).toEqual(["parameters Start"]);
  });

  it("reports edited Analytics, Inbox, preferences, and Queue operations", () => {
    const families = [analyticsRoutes, inboxRoutes, preferencesRoutes, queueRoutes];
    expect(drifted(families)).toEqual([]);

    const widened = specification.replace(
      "    Limit:\n      name: limit\n      in: query\n      schema:\n        type: integer\n        minimum: 1\n        maximum: 100\n",
      "    Limit:\n      name: limit\n      in: query\n      schema:\n        type: integer\n        minimum: 1\n        maximum: 500\n",
    );
    expect(widened).not.toBe(specification);
    expect(new Set(drifted(families, widened))).toEqual(new Set(["parameters Limit"]));

    const unbounded = specification.replace(
      "            maxLength: 254\n    PublishingPreferences:",
      "            maxLength: 255\n    PublishingPreferences:",
    );
    expect(drifted(families, unbounded)).toEqual(["schemas EmailNotificationChannel"]);
  });

  it("keeps inline path parameters and the workspace header first on Queue paths", () => {
    const families = [queueRoutes];
    const stripped = specification.replace(
      '  /queues/{queue_id}:\n    parameters:\n      - $ref: "#/components/parameters/XWorkspaceId"\n      - name: queue_id\n',
      '  /queues/{queue_id}:\n    parameters:\n      - name: queue_id\n        in: path\n        required: true\n        schema: { type: string, format: uuid }\n      - $ref: "#/components/parameters/XWorkspaceId"\n      - name: queue_id\n',
    );
    expect(stripped).not.toBe(specification);
    expect(drifted(families, stripped)).toEqual(["paths /queues/{queue_id}"]);

    const unscoped: RouteFamily = { ...queueRoutes, workspaceFirst: false };
    expect(drifted([unscoped])).toEqual(["paths /queues/{queue_id}/posts/{post_id}"]);
  });

  it("leaves provider option schemas owned by the specification alone", () => {
    const families = [postRoutes, distributionRoutes];
    const edited = specification
      .replace(
        "Provider choices saved on a Post, including incomplete drafts.",
        "Provider choices edited by hand.",
      )
      .replace(
        "    ProviderPublishOptions:\n      type: object\n",
        "    ProviderPublishOptions:\n      type: object\n      description: Edited by hand.\n",
      );
    expect(edited).not.toBe(specification);
    expect(drifted(families, edited)).toEqual([]);
  });

  it("reports any registered API route absent from openapi.yaml while allowing ADR exceptions", () => {
    const app = createApiApp();
    expect(missingOpenApiOperations(specification, app.routes)).toEqual([]);

    expect(
      missingOpenApiOperations(specification, [
        ...app.routes,
        { method: "GET", path: "/api/v1/undocumented" },
        { method: "POST", path: "/api/v1/posts/:postId/undocumented" },
      ]),
    ).toEqual(["GET /api/v1/undocumented", "POST /api/v1/posts/:postId/undocumented"]);

    const withoutCurrentUser = specification.replace(
      "  /users/me:\n    parameters:\n      - $ref: \"#/components/parameters/XWorkspaceId\"\n    get:\n",
      "  /users/me:\n    parameters:\n      - $ref: \"#/components/parameters/XWorkspaceId\"\n    head:\n",
    );
    expect(missingOpenApiOperations(withoutCurrentUser, app.routes)).toEqual([
      "GET /api/v1/users/me",
    ]);

    expect(
      missingOpenApiOperations(specification, [
        { method: "GET", path: "/api/v1/provider-media/*" },
        { method: "POST", path: "/operator/v1/distributions/:id/reconciliation" },
        { method: "GET", path: "/api/v1/flows/graph" },
        { method: "GET", path: "/api/v1/flows/runs" },
        { method: "GET", path: "/api/v1/flows/runs/:runId" },
        { method: "GET", path: "/api/v1/flows/runs/:runId/steps" },
        { method: "ALL", path: "/api/auth/*" },
      ]),
    ).toEqual([]);

    expect(
      missingOpenApiOperations(specification, [
        ...app.routes,
        { method: "ALL", path: "/api/v1/hidden/*" },
        { method: "POST", path: "/api/v1/provider-media/extra" },
        { method: "GET", path: "/operator/v1/extra" },
        { method: "GET", path: "/api/v1/flows/extra" },
      ]),
    ).toEqual([
      "ALL /api/v1/hidden/*",
      "POST /api/v1/provider-media/extra",
      "GET /operator/v1/extra",
      "GET /api/v1/flows/extra",
    ]);
  });
});
