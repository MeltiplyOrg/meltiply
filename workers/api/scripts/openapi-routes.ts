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
  422: "Unprocessable",
  429: "RateLimited",
} satisfies Record<ErrorStatus, string>;

export interface ContractNode {
  readonly pointer: readonly string[];
  readonly value: unknown;
}

const reference = (kind: "parameters" | "responses", name: string) => ({
  $ref: `#/components/${kind}/${name}`,
});
const json = (schema: z.ZodType) => ({ "application/json": { schema } });

function route(tag: string, operation: QueryOperation | MutationOperation) {
  const body = operation.method === "get" ? undefined : operation.body;
  return createRoute({
    tags: [tag],
    operationId: operation.operationId,
    summary: operation.summary,
    description: operation.description,
    method: operation.method,
    path: operation.path,
    parameters: operation.method === "get" ? [] : [reference("parameters", "IdempotencyKey")],
    request: {
      ...(operation.params instanceof z.ZodObject ? { params: operation.params } : {}),
      ...(body instanceof z.ZodObject ? { body: { required: true, content: json(body) } } : {}),
    },
    responses: {
      [operation.status]: {
        description: operation.success.description,
        content: json(operation.success.schema),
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
  const parameters = new Map<string, unknown>();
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
      pointer: ["paths", path],
      value: {
        parameters: [...shared, "XWorkspaceId"].map((name) => reference("parameters", name)),
        ...Object.fromEntries(operations),
      },
    };
  });
  return [
    ...paths,
    ...Object.entries(document.components?.schemas ?? {}).map(([name, value]) => ({
      pointer: ["components", "schemas", name],
      value,
    })),
    ...[...parameters].map(([name, value]) => ({
      pointer: ["components", "parameters", name],
      value,
    })),
  ].map(({ pointer, value }) => ({ pointer, value: JSON.parse(JSON.stringify(value)) }));
}

function valueAt(document: unknown, pointer: readonly string[]): unknown {
  return pointer.reduce<unknown>(
    (node, key) => (typeof node === "object" && node !== null ? Reflect.get(node, key) : undefined),
    document,
  );
}

export function contractDrift(
  specification: string,
  families: readonly RouteFamily[] = routeFamilies,
): ContractNode[] {
  const committed: unknown = YAML.parse(specification);
  return families.flatMap((family) => {
    const nodes = familyNodes(family);
    const generated = new Set(nodes.map((node) => node.pointer.join(" ")));
    const stray = Object.keys(Object(valueAt(committed, ["paths"])))
      .filter((path) => path === family.prefix || path.startsWith(`${family.prefix}/`))
      .filter((path) => !generated.has(`paths ${path}`))
      .map((path) => ({ pointer: ["paths", path], value: undefined }));
    return [
      ...nodes.filter((node) => !isDeepStrictEqual(valueAt(committed, node.pointer), node.value)),
      ...stray,
    ];
  });
}

function indent(text: string, column: number): string {
  return text.trimEnd().replaceAll(/\n(?!\n)/g, `\n${" ".repeat(column)}`);
}

function replaceNode(specification: string, { pointer, value }: ContractNode): string {
  const document = YAML.parseDocument(specification);
  const parent = document.getIn(pointer.slice(0, -1), true);
  const key = pointer.at(-1);
  if (!YAML.isMap(parent) || !parent.range || key === undefined || value === undefined) {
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
  for (const { pointer, value } of drift) {
    process.stderr.write(`${pointer.join(" ")}\nschema: ${JSON.stringify(value)}\n`);
  }
  process.stderr.write(
    "openapi.yaml differs from the route schemas; run bun run contract:generate\n",
  );
  process.exitCode = 1;
}

if (import.meta.main) main(process.argv[2]);
