import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { z } from "zod";

import { routeFamilies } from "../src/contract/families";
import type {
  ErrorStatus,
  MutationOperation,
  QueryOperation,
  RouteFamily,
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

function route(tag: string, operation: QueryOperation | MutationOperation) {
  const body = operation.method === "get" ? undefined : operation.body;
  const bodyRequired = operation.method === "get" ? true : !operation.bodyOptional;
  const responseHeaders = operation.responseHeaders
    ? Object.fromEntries(
        Object.entries(operation.responseHeaders).map(([header, component]) => [
          header,
          reference("headers", component),
        ]),
      )
    : undefined;
  return createRoute({
    tags: [tag],
    operationId: operation.operationId,
    summary: operation.summary,
    ...(operation.description !== undefined ? { description: operation.description } : {}),
    method: operation.method,
    path: operation.path,
    parameters: operation.method === "get" ? [] : [reference("parameters", "IdempotencyKey")],
    request: {
      ...(operation.params instanceof z.ZodObject ? { params: operation.params } : {}),
      ...(body instanceof z.ZodObject
        ? { body: { required: bodyRequired, content: content(body) } }
        : {}),
    },
    responses: {
      [operation.status]: {
        description: operation.success.description,
        ...(responseHeaders ? { headers: responseHeaders } : {}),
        ...(operation.success.schema instanceof z.ZodUndefined
          ? {}
          : { content: content(operation.success.schema) }),
      },
      ...Object.fromEntries(
        operation.errors.map((status) => [status, reference("responses", errorResponses[status])]),
      ),
    },
  });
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
    const operations = (["get", "put", "post", "delete", "patch"] as const).flatMap((method) => {
      const operation = item[method];
      if (!operation) return [];
      const own = (operation.parameters ?? []).filter((parameter) => {
        if (!("in" in parameter) || parameter.in !== "path") return true;
        const component = family.pathParameters[parameter.name];
        if (!component || !parameter.schema || "$ref" in parameter.schema) {
          throw new TypeError(`${path}: no component declared for parameter ${parameter.name}`);
        }
        const { description: _description, ...schema } = parameter.schema;
        parameters.set(component, { ...parameter, schema });
        shared.add(component);
        return false;
      });
      return [[method, { ...operation, parameters: own.length > 0 ? own : undefined }] as const];
    });
    return {
      section: "paths" as const,
      name: path,
      value: {
        parameters: [...shared, "XWorkspaceId"].map((name) => reference("parameters", name)),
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
  ].map((node) => ({ ...node, value: json.parse(JSON.parse(JSON.stringify(node.value))) }));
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
      .filter((path) => !generated.some((node) => node.section === "paths" && node.name === path))
      .map((name) => ({ section: "paths" as const, name, value: undefined }));
    return [
      ...generated.filter(
        (node) => !isDeepStrictEqual(committed[node.section][node.name], node.value),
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

function main(command: string | undefined): void {
  const path = fileURLToPath(new URL("../../../packages/contracts/openapi.yaml", import.meta.url));
  const specification = readFileSync(path, "utf8");
  const drift = contractDrift(specification);
  if (command === "write") {
    if (drift.length > 0) writeFileSync(path, applyDrift(specification, drift));
    return;
  }
  if (command !== "check") throw new TypeError("usage: openapi-routes.ts check|write");
  if (drift.length === 0) return;
  for (const node of drift) {
    process.stderr.write(`${pointerOf(node).join(" ")}\nschema: ${JSON.stringify(node.value)}\n`);
  }
  process.stderr.write(
    "openapi.yaml differs from the route schemas; run bun run contract:generate\n",
  );
  process.exitCode = 1;
}

if (import.meta.main) main(process.argv[2]);
