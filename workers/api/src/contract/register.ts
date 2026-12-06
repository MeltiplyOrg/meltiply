import type { RequestContext } from "@meltiply/domain";
import { Effect } from "effect";
import type { Context, Hono } from "hono";
import { z } from "zod";

import { CoreApiError } from "../api-errors";
import type { IdempotentResult } from "../core-types";
import { fromPromise } from "../effect/route";
import { runRouteEffect } from "../effect/runtime";
import type { ApiWorkerEnvironment } from "../env";
import { idempotencyHeaders, jsonResponse } from "../responses";
import { idempotencyKey, jsonBody, onlyKeys } from "../validation";
import type { MutationOperation, QueryOperation } from "./operation";

const pathParameterPattern = /\{(\w+)\}/g;
const snakeSeparatorPattern = /_(\w)/g;

function honoParameter(name: string): string {
  return name.replace(snakeSeparatorPattern, (_match, letter: string) => letter.toUpperCase());
}

function honoPath(path: string): string {
  return `/api/v1${path.replace(pathParameterPattern, (_match, name: string) => `:${honoParameter(name)}`)}`;
}

function parseInput<Output>(
  schema: z.ZodType<Output>,
  value: Awaited<ReturnType<typeof jsonBody>> | undefined,
  code: "invalid_request" | "validation_error",
): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new CoreApiError(400, code, result.error.issues[0]?.message ?? "The request is invalid.");
}

function readParams<Output>(
  c: Context<ApiWorkerEnvironment>,
  path: string,
  schema: z.ZodType<Output>,
): Output {
  const value =
    schema instanceof z.ZodUndefined
      ? undefined
      : Object.fromEntries(
          Array.from(path.matchAll(pathParameterPattern), ([, name = ""]) => [
            name,
            c.req.param(honoParameter(name)),
          ]),
        );
  return parseInput(schema, value, "invalid_request");
}

async function readBody<Output>(
  c: Context<ApiWorkerEnvironment>,
  schema: z.ZodType<Output>,
): Promise<Output> {
  const body = schema instanceof z.ZodUndefined ? undefined : await jsonBody(c);
  if (body && schema instanceof z.ZodObject) onlyKeys(body, Object.keys(schema.shape));
  return parseInput(schema, body, "validation_error");
}

export function registerQuery<Params, Success, Failure>(
  app: Hono<ApiWorkerEnvironment>,
  operation: QueryOperation<Params, Success>,
  handle: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
  ) => Effect.Effect<Success, Failure, RequestContext>,
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path), (c) =>
    runRouteEffect(
      c,
      Effect.gen(function* () {
        const params = yield* fromPromise(() => readParams(c, operation.path, operation.params));
        const value = yield* handle(c, params);
        return jsonResponse(value, operation.status, c.get("requestId"));
      }),
    ),
  );
}

export function registerMutation<Params, Body, Success, Failure>(
  app: Hono<ApiWorkerEnvironment>,
  operation: MutationOperation<Params, Body, Success>,
  handle: (
    c: Context<ApiWorkerEnvironment>,
    input: { body: Body; idempotencyKey: string; params: Params },
  ) => Effect.Effect<IdempotentResult<Success>, Failure, RequestContext>,
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path), (c) =>
    runRouteEffect(
      c,
      Effect.gen(function* () {
        const params = yield* fromPromise(() => readParams(c, operation.path, operation.params));
        const body = yield* fromPromise(() => readBody(c, operation.body));
        const key = yield* fromPromise(() => idempotencyKey(c));
        const result = yield* handle(c, { body, idempotencyKey: key, params });
        return jsonResponse(result.value, operation.status, c.get("requestId"), {
          ...idempotencyHeaders(result.replayed),
        });
      }),
    ),
  );
}
