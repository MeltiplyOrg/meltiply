import type { DatabaseError, RequestContext } from "@meltiply/domain";
import { Effect, type Layer } from "effect";
import type { Context, Hono } from "hono";
import { z } from "zod";

import { CoreApiError } from "../api-errors";
import { scheduleBackgroundWork } from "../background-continuation";
import type { IdempotentResult } from "../core-types";
import { fromPromise } from "../effect/route";
import { runRouteEffect } from "../effect/runtime";
import type { ApiWorkerEnv, ApiWorkerEnvironment } from "../env";
import {
  conditionalJsonResponse,
  idempotencyHeaders,
  jsonResponse,
  noContentResponse,
} from "../responses";
import { idempotencyKey, jsonBody, onlyKeys } from "../validation";
import {
  objectShape,
  NoContentResult,
  RedirectTo,
  VerbatimJson,
  type MutationOperation,
  type QueryOperation,
} from "./operation";

type MutationResult<Success> = [Success] extends [undefined]
  ? { replayed: boolean; value?: undefined }
  : IdempotentResult<Success>;

type GuardFailure = CoreApiError | DatabaseError;

const noStoreHeaders = { "Cache-Control": "no-store" };
const codeOverride = z.enum(["invalid_request", "invalid_range"]);

const pathParameterPattern = /\{(\w+)\}/g;
const snakeSeparatorPattern = /_(\w)/g;

function honoParameter(name: string): string {
  return name.replace(snakeSeparatorPattern, (_match, letter: string) => letter.toUpperCase());
}

function honoPath(path: string): string {
  return `/api/v1${path.replace(pathParameterPattern, (_match, name: string) => `:${honoParameter(name)}`)}`;
}

function invalidInput(
  error: z.ZodError,
  code: "invalid_request" | "validation_error",
  order: readonly string[] = [],
) {
  const rank = (issue: z.core.$ZodIssue) => {
    const index = order.indexOf(String(issue.path[0]));
    return issue.path.length === 0 || index < 0 ? order.length : index;
  };
  const issue = error.issues.toSorted((left, right) => rank(left) - rank(right))[0];
  const override =
    issue?.code === "custom" ? codeOverride.safeParse(issue.params?.code) : undefined;
  return new CoreApiError(
    400,
    override?.success ? override.data : code,
    issue?.message ?? "The request is invalid.",
  );
}

function parseInput<Output>(
  schema: z.ZodType<Output>,
  value: Awaited<ReturnType<typeof jsonBody>> | undefined,
  code: "invalid_request" | "validation_error",
): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw invalidInput(result.error, code, Object.keys(objectShape(schema)?.shape ?? {}));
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
  optional: boolean,
  unprocessable: MutationOperation["unprocessableBody"],
): Promise<Output> {
  const body = schema instanceof z.ZodUndefined ? undefined : await jsonBody(c, optional);
  if (unprocessable) {
    const result = schema.safeParse(body);
    if (result.success) return result.data;
    throw new CoreApiError(
      422,
      "validation_error",
      unprocessable.message ??
        result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  const shape = objectShape(schema);
  if (body && shape) onlyKeys(body, Object.keys(shape.shape));
  return parseInput(schema, body, "validation_error");
}

function queryInput<Output>(
  c: Context<ApiWorkerEnvironment>,
  schema: z.ZodType<Output>,
  blank: readonly string[] = [],
) {
  const shape = objectShape(schema);
  const value = shape
    ? Object.fromEntries(
        Object.keys(shape.shape).flatMap((name) => {
          const raw = c.req.query(name);
          return raw || (raw !== undefined && blank.includes(name)) ? [[name, raw]] : [];
        }),
      )
    : undefined;
  return schema.safeParse(value);
}

// Authorization that legacy routes ran before (`before`) or between (`beforeQuery`) input checks.
interface QueryGuards<Params, R> {
  readonly before?: (c: Context<ApiWorkerEnvironment>) => Effect.Effect<void, GuardFailure, R>;
  readonly beforeQuery?: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
  ) => Effect.Effect<void, GuardFailure, R>;
}

interface MutationGuards<Params, Body, R> {
  readonly before?: (c: Context<ApiWorkerEnvironment>) => Effect.Effect<void, GuardFailure, R>;
  readonly beforeKey?: (
    c: Context<ApiWorkerEnvironment>,
    input: { body: Body; params: Params },
  ) => Effect.Effect<void, GuardFailure, R>;
}

interface QueryHooks<Params, Success, Failure, R> extends QueryGuards<Params, RequestContext | R> {
  readonly onInvalidQuery?: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
  ) => Effect.Effect<Success | RedirectTo | VerbatimJson, Failure, RequestContext | R>;
  readonly settleInBackground?: boolean;
}

export function registerQuery<Params, Success, Query, Failure, R = never>(
  app: Hono<ApiWorkerEnvironment>,
  operation: QueryOperation<Params, Success, Query>,
  handle: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
    query: Query,
  ) => Effect.Effect<Success | RedirectTo | VerbatimJson, Failure, RequestContext | R>,
  resolveLayer?: (env: ApiWorkerEnv) => Layer.Layer<R, never, never>,
  hooks: QueryHooks<Params, Success, Failure, R> = {},
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path), (c) => {
    const response = runRouteEffect(
      c,
      Effect.gen(function* () {
        if (hooks.before) yield* hooks.before(c);
        const params = yield* fromPromise(() => readParams(c, operation.path, operation.params));
        if (hooks.beforeQuery) yield* hooks.beforeQuery(c, params);
        const parsed = queryInput(c, operation.query, operation.blankQuery);
        const value = parsed.success
          ? yield* handle(c, params, parsed.data)
          : hooks.onInvalidQuery
            ? yield* hooks.onInvalidQuery(c, params)
            : yield* Effect.fail(
                invalidInput(
                  parsed.error,
                  "invalid_request",
                  operation.validationOrder ??
                    Object.keys(objectShape(operation.query)?.shape ?? {}),
                ),
              );
        if (value instanceof RedirectTo) {
          return Response.redirect(value.location, operation.redirect?.status ?? 302);
        }
        if (value instanceof VerbatimJson) {
          return jsonResponse(
            value.body,
            200,
            c.get("requestId"),
            operation.noStore ? noStoreHeaders : undefined,
          );
        }
        if (operation.conditional) {
          return yield* fromPromise(() => conditionalJsonResponse(c, value));
        }
        return jsonResponse(
          value,
          200,
          c.get("requestId"),
          operation.noStore ? noStoreHeaders : undefined,
        );
      }),
      resolveLayer?.(c.env),
    );
    if (hooks.settleInBackground) {
      scheduleBackgroundWork(
        c,
        response.then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    return response;
  });
}

export function registerMutation<Params, Body, Success, Failure, R = never>(
  app: Hono<ApiWorkerEnvironment>,
  operation: MutationOperation<Params, Body, Success>,
  handle: (
    c: Context<ApiWorkerEnvironment>,
    input: { body: Body; idempotencyKey: string; params: Params },
  ) => Effect.Effect<
    MutationResult<Success> | NoContentResult | VerbatimJson,
    Failure,
    RequestContext | R
  >,
  resolveLayer?: (env: ApiWorkerEnv) => Layer.Layer<R, never, never>,
  guards: MutationGuards<Params, Body, RequestContext | R> = {},
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path), (c) =>
    runRouteEffect(
      c,
      Effect.gen(function* () {
        if (guards.before) yield* guards.before(c);
        const params = yield* fromPromise(() => readParams(c, operation.path, operation.params));
        const body = yield* fromPromise(() =>
          readBody(c, operation.body, Boolean(operation.bodyOptional), operation.unprocessableBody),
        );
        if (guards.beforeKey) yield* guards.beforeKey(c, { body, params });
        const key = operation.keyless ? "" : yield* fromPromise(() => idempotencyKey(c));
        const result = yield* handle(c, { body, idempotencyKey: key, params });
        const replayed =
          result instanceof NoContentResult || result instanceof VerbatimJson
            ? result.wasReplayed
            : result.replayed;
        const headers = {
          ...idempotencyHeaders(replayed),
          ...(operation.noStore ? noStoreHeaders : {}),
        };
        if (result instanceof NoContentResult || operation.status === 204) {
          return noContentResponse(c.get("requestId"), headers);
        }
        return jsonResponse(
          result instanceof VerbatimJson ? result.body : result.value,
          operation.status,
          c.get("requestId"),
          headers,
        );
      }),
      resolveLayer?.(c.env),
    ),
  );
}
