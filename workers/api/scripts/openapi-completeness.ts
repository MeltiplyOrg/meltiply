import YAML from "yaml";
import { z } from "zod";

import { createApiApp } from "../src/app";

const json = z.json();
const jsonObject = z.record(z.string(), json);
const pathsDocument = z.object({ paths: jsonObject });

const httpMethods = ["get", "put", "post", "delete", "patch"] as const;
const openApiParameterPattern = /\{[^}]+\}/g;
const honoParameterPattern = /:[^/]+/g;

const documentedMiddlewareRoutes = new Set([
  "ALL /*",
  "ALL /api/v1/*",
  "ALL /api/auth/*",
  "ALL /operator/v1/*",
  "ALL /api/v1/workspace-invitations/*",
]);

const documentedExceptionRoutes = new Set([
  "ALL /api/v1/webhooks/polar",
  "POST /api/v1/webhooks/polar",
  "GET /api/v1/provider-media/*",
  "POST /operator/v1/distributions/:id/reconciliation",
  "GET /api/v1/flows/graph",
  "GET /api/v1/flows/runs",
  "GET /api/v1/flows/runs/:runId",
  "GET /api/v1/flows/runs/:runId/steps",
]);

function normalizeContractPath(path: string): string {
  return path.replace(openApiParameterPattern, "{}").replace(honoParameterPattern, "{}");
}

function isDocumentedExceptionRoute(method: string, path: string): boolean {
  const key = `${method} ${path}`;
  return documentedMiddlewareRoutes.has(key) || documentedExceptionRoutes.has(key);
}

export function missingOpenApiOperations(
  specification: string,
  routes: readonly { readonly method: string; readonly path: string }[] = createApiApp().routes,
): string[] {
  const { paths } = pathsDocument.parse(YAML.parse(specification));
  const documented = new Set<string>();
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = jsonObject.safeParse(item);
    if (!pathItem.success) continue;
    for (const method of httpMethods) {
      if (pathItem.data[method] !== undefined) {
        documented.add(`${method} ${normalizeContractPath(path)}`);
      }
    }
  }
  const missing: string[] = [];
  const seen = new Set<string>();
  if (!documented.has("get /api/auth/setup-status")) {
    missing.push("GET /api/auth/setup-status");
  }
  for (const route of routes) {
    const method = route.method.toUpperCase();
    const key = `${method} ${route.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isDocumentedExceptionRoute(method, route.path)) continue;
    const apiPath = route.path.startsWith("/api/v1/")
      ? route.path.slice("/api/v1".length)
      : route.path;
    if (!documented.has(`${method.toLowerCase()} ${normalizeContractPath(apiPath)}`)) {
      missing.push(key);
    }
  }
  return missing;
}
