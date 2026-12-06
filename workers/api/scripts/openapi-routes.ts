import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { z } from "zod";

import { createApiApp } from "../src/app";
import { routeFamilies } from "../src/contract/families";
import {
  ErrorEnvelope,
  objectShape,
  type ErrorStatus,
  type MutationOperation,
  type QueryOperation,
  type RouteFamily,
} from "../src/contract/operation";

const errorResponses = {
  400: "BadRequest",
  401: "Unauthorized",
  403: "Forbidden",
  404: "NotFound",
  409: "Conflict",
  413: "PayloadTooLarge",
  415: "UnsupportedMediaType",
  422: "Unprocessable",
  429: "RateLimited",
  502: "UpstreamError",
  503: "ServiceUnavailable",
} satisfies Record<ErrorStatus, string>;

type Section = "parameters" | "paths" | "schemas";
type Json = z.output<typeof json>;

export interface ContractNode {
  readonly section: Section;
  readonly name: string;
  readonly value: Json | undefined;
}

const json = z.json();
const nodes = z.record(z.string(), json);
const committedDocument = z.object({
  paths: nodes,
  components: z.object({ parameters: nodes, schemas: nodes }),
});

const reference = (kind: "headers" | "parameters" | "responses", name: string) => ({
  $ref: `#/components/${kind}/${name}`,
});
const content = (schema: z.ZodType) => ({ "application/json": { schema } });
const redirectHeaders = { Location: { schema: { type: "string", format: "uri" } } } as const;

function successHeaders(operation: QueryOperation | MutationOperation) {
  const declared = Object.entries(operation.responseHeaders ?? {}).map(([header, definition]) => {
    const named = z.string().safeParse(definition);
    return [
      header,
      named.success ? reference("headers", named.data) : { schema: definition },
    ] as const;
  });
  const conditional = operation.method === "get" && operation.conditional;
  const redirected = operation.status === 302 || operation.status === 307;
  return {
    ...Object.fromEntries(declared),
    ...(conditional ? { ETag: { schema: { type: "string" } } } : {}),
    ...(redirected ? redirectHeaders : {}),
  };
}

function idempotencyParameters(operation: QueryOperation | MutationOperation) {
  return operation.method === "get" || operation.keyless
    ? []
    : [reference("parameters", operation.idempotencyParameter ?? "IdempotencyKey")];
}

function goneResponse(operation: QueryOperation | MutationOperation) {
  return Object.fromEntries(
    operation.gone ? [[410, { description: operation.gone, content: content(ErrorEnvelope) }]] : [],
  );
}

function route(tag: string, operation: QueryOperation | MutationOperation) {
  const body =
    operation.method !== "get" && operation.body instanceof z.ZodType && objectShape(operation.body)
      ? operation.body
      : undefined;
  const bodyRequired = operation.method === "get" ? true : !operation.bodyOptional;
  const query = operation.method === "get" ? objectShape(operation.query) : undefined;
  const redirect = operation.method === "get" ? operation.redirect : undefined;
  const conditional = operation.method === "get" && operation.conditional;
  const noContent = operation.method === "get" ? undefined : operation.alsoNoContent;
  const headers = successHeaders(operation);
  const params = objectShape(operation.params);
  return createRoute({
    tags: [tag],
    operationId: operation.operationId,
    summary: operation.summary,
    ...(operation.description !== undefined ? { description: operation.description } : {}),
    ...(operation.public ? { security: [] } : {}),
    method: operation.method,
    path: operation.path,
    parameters: idempotencyParameters(operation),
    request: {
      ...(params ? { params } : {}),
      ...(query ? { query } : {}),
      ...(body ? { body: { required: bodyRequired, content: content(body) } } : {}),
    },
    responses: {
      [operation.status]: {
        description: operation.success.description,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(operation.success.schema instanceof z.ZodUndefined
          ? {}
          : { content: content(operation.success.schema) }),
      },
      ...(redirect
        ? { [redirect.status]: { description: redirect.description, headers: redirectHeaders } }
        : {}),
      ...(conditional ? { 304: { description: "Not modified." } } : {}),
      ...(noContent ? { 204: { description: noContent.description } } : {}),
      ...goneResponse(operation),
      ...Object.fromEntries(
        operation.errors.map((status) => [status, reference("responses", errorResponses[status])]),
      ),
    },
  });
}

const jsonObject = z.record(z.string(), json);

function constOverridesEnum(value: Json): Json {
  if (Array.isArray(value)) return value.map(constOverridesEnum);
  const object = jsonObject.safeParse(value);
  if (!object.success) return value;
  const entries = Object.entries(object.data);
  const constant = object.data.const;
  return Object.fromEntries(
    entries.flatMap(([key, member]) =>
      key === "enum" &&
      constant !== undefined &&
      Array.isArray(member) &&
      member.length === 1 &&
      member[0] === constant
        ? []
        : [[key, constOverridesEnum(member)]],
    ),
  );
}

function withoutSchemaDescription<Parameter extends { description?: string; schema?: object }>(
  parameter: Parameter,
): Omit<Parameter, "description"> | Parameter {
  if (!parameter.schema) return parameter;
  if ("$ref" in parameter.schema) {
    const { description: _hoisted, ...named } = parameter;
    return named;
  }
  const { description: _description, ...schema } = parameter.schema as { description?: string };
  return { ...parameter, schema };
}

function queryComponents(
  family: RouteFamily,
  path: string,
  method: "delete" | "get" | "patch" | "post" | "put",
): Readonly<Record<string, string>> | undefined {
  const operation = family.operations.find(
    (candidate) => candidate.path === path && candidate.method === method,
  );
  return operation?.method === "get" ? operation.queryComponents : undefined;
}

function withoutDefaultRequired(value: Json): Json {
  if (Array.isArray(value)) return value.map(withoutDefaultRequired);
  const object = jsonObject.safeParse(value);
  if (!object.success) return value;
  const parameter = object.data.in !== undefined && object.data.required === false;
  return Object.fromEntries(
    Object.entries(object.data).flatMap(([key, member]) =>
      parameter && key === "required" ? [] : [[key, withoutDefaultRequired(member)]],
    ),
  );
}

function isPublic(family: RouteFamily, path: string): boolean {
  return (
    family.workspaceHeader === false ||
    family.operations
      .filter((operation) => operation.path === path)
      .every((operation) => operation.public)
  );
}

function familyNodes(family: RouteFamily): ContractNode[] {
  const app = new OpenAPIHono();
  for (const operation of family.operations) {
    app.openAPIRegistry.registerPath(route(family.tag, operation));
  }
  const document = app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: family.tag, version: "0" },
  });
  const parameters = new Map<string, object>();
  const paths = Object.entries(document.paths ?? {}).map(([path, item]) => {
    const shared = new Set<string>();
    const inline = new Map<string, object>();
    const operations = (["get", "put", "post", "delete", "patch"] as const).flatMap((method) => {
      const operation = item[method];
      if (!operation) return [];
      const own = (operation.parameters ?? []).flatMap((parameter): (typeof parameter)[] => {
        if (!("in" in parameter)) return [parameter];
        if (parameter.in === "query") {
          const component = queryComponents(family, path, method)?.[parameter.name];
          if (!component) return [withoutSchemaDescription(parameter)];
          parameters.set(component, withoutSchemaDescription(parameter));
          return [reference("parameters", component)];
        }
        if (parameter.in !== "path") return [parameter];
        if (family.inlinePathParameters?.includes(parameter.name)) {
          inline.set(parameter.name, withoutSchemaDescription(parameter));
          return [];
        }
        const component = family.pathParameters[parameter.name];
        if (!component || !parameter.schema) {
          throw new TypeError(`${path}: no component declared for parameter ${parameter.name}`);
        }
        parameters.set(component, withoutSchemaDescription(parameter));
        shared.add(component);
        return [];
      });
      return [[method, { ...operation, parameters: own.length > 0 ? own : undefined }] as const];
    });
    const pathParameters = [
      ...[
        ...(family.workspaceFirst && !isPublic(family, path) ? ["XWorkspaceId"] : []),
        ...shared,
        ...(!family.workspaceFirst && !isPublic(family, path) ? ["XWorkspaceId"] : []),
      ].map((name) => reference("parameters", name)),
      ...inline.values(),
    ];
    return {
      section: "paths" as const,
      name: path,
      value: {
        ...(pathParameters.length > 0 ? { parameters: pathParameters } : {}),
        ...Object.fromEntries(operations),
      },
    };
  });
  return [
    ...paths,
    ...Object.entries(document.components?.schemas ?? {}).map(([name, value]) => ({
      section: "schemas" as const,
      name,
      value,
    })),
    ...Array.from(parameters, ([name, value]) => ({
      section: "parameters" as const,
      name,
      value,
    })),
  ].flatMap((node) =>
    node.section === "schemas" &&
    (node.name === ErrorEnvelope.meta()?.id || family.externalSchemas?.includes(node.name))
      ? []
      : [
          {
            ...node,
            value: constOverridesEnum(json.parse(JSON.parse(JSON.stringify(node.value)))),
          },
        ],
  );
}

export function contractDrift(
  specification: string,
  families: readonly RouteFamily[] = routeFamilies,
): ContractNode[] {
  const { paths, components } = committedDocument.parse(YAML.parse(specification));
  const committed = { paths, ...components };
  return families.flatMap((family) => {
    const generated = familyNodes(family);
    const prefixes = [family.prefix, ...(family.additionalPrefixes ?? [])];
    const stray = Object.keys(paths)
      .filter((path) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)))
      .filter(
        (path) =>
          !(family.excludedPrefixes ?? []).some(
            (prefix) => path === prefix || path.startsWith(`${prefix}/`),
          ),
      )
      .filter((path) => !generated.some((node) => node.section === "paths" && node.name === path))
      .map((name) => ({ section: "paths" as const, name, value: undefined }));
    return [
      ...generated.filter(
        (node) =>
          !isDeepStrictEqual(
            withoutDefaultRequired(committed[node.section][node.name] ?? null),
            withoutDefaultRequired(node.value ?? null),
          ),
      ),
      ...stray,
    ];
  });
}

function pointerOf({ section, name }: ContractNode): string[] {
  return section === "paths" ? [section, name] : ["components", section, name];
}

function indent(text: string, column: number): string {
  return text.trimEnd().replaceAll(/\n(?!\n)/g, `\n${" ".repeat(column)}`);
}

function replaceNode(specification: string, node: ContractNode): string {
  const { name: key, value } = node;
  const pointer = pointerOf(node);
  const document = YAML.parseDocument(specification);
  const parent = document.getIn(pointer.slice(0, -1), true);
  if (!YAML.isMap(parent) || !parent.range || value === undefined) {
    throw new TypeError(`Edit openapi.yaml by hand: ${pointer.join(" ")}`);
  }
  const columnOf = (offset: number) => offset - specification.lastIndexOf("\n", offset - 1) - 1;
  const options = { aliasDuplicateObjects: false, lineWidth: 0 };
  const current = parent.get(key, true);
  if (YAML.isNode(current) && current.range) {
    const [start, end] = current.range;
    const newline = specification.slice(start, end).endsWith("\n") ? "\n" : "";
    const rendered = indent(YAML.stringify(value, options), columnOf(start));
    return specification.slice(0, start) + rendered + newline + specification.slice(end);
  }
  const first = parent.items[0]?.key;
  const column = YAML.isNode(first) && first.range ? columnOf(first.range[0]) : 0;
  const end = parent.range[1];
  const rendered = indent(YAML.stringify({ [key]: value }, options), column);
  return `${specification.slice(0, end)}${" ".repeat(column)}${rendered}\n${specification.slice(end)}`;
}

export function applyDrift(specification: string, drift: readonly ContractNode[]): string {
  return drift.reduce(replaceNode, specification);
}

const httpMethods = ["get", "put", "post", "delete", "patch"] as const;
const openApiParameterPattern = /\{[^}]+\}/g;
const honoParameterPattern = /:[^/]+/g;

function normalizeContractPath(path: string): string {
  return path.replace(openApiParameterPattern, "{}").replace(honoParameterPattern, "{}");
}

function isDocumentedExceptionRoute(method: string, path: string): boolean {
  if (method === "ALL" && (path === "/*" || path.endsWith("/*"))) return true;
  if (path === "/api/v1/provider-media/*") return true;
  if (path.startsWith("/operator/v1/")) return true;
  if (path === "/api/v1/flows" || path.startsWith("/api/v1/flows/")) return true;
  return false;
}

export function missingOpenApiOperations(
  specification: string,
  routes: readonly { readonly method: string; readonly path: string }[] = createApiApp().routes,
): string[] {
  const { paths } = committedDocument.parse(YAML.parse(specification));
  const documented = new Set<string>();
  for (const [path, item] of Object.entries(paths)) {
    if (!PredicatePathItem(item)) continue;
    for (const method of httpMethods) {
      if (item[method] !== undefined) {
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

function PredicatePathItem(value: Json): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function main(command: string | undefined): void {
  const path = fileURLToPath(new URL("../../../packages/contracts/openapi.yaml", import.meta.url));
  const specification = readFileSync(path, "utf8");
  const drift = contractDrift(specification);
  if (command === "write") {
    if (drift.length > 0) writeFileSync(path, applyDrift(specification, drift));
    return;
  }
  if (command !== "check") throw new TypeError("usage: openapi-routes.ts check|write");
  const missing = missingOpenApiOperations(specification);
  if (drift.length === 0 && missing.length === 0) return;
  for (const node of drift) {
    process.stderr.write(`${pointerOf(node).join(" ")}\nschema: ${JSON.stringify(node.value)}\n`);
  }
  if (drift.length > 0) {
    process.stderr.write(
      "openapi.yaml differs from the route schemas; run bun run contract:generate\n",
    );
  }
  for (const operation of missing) {
    process.stderr.write(`missing from openapi.yaml: ${operation}\n`);
  }
  process.exitCode = 1;
}

if (import.meta.main) main(process.argv[2]);
