import type { DatabaseError, RequestContext } from "@meltiply/domain";
import { Effect, Predicate, type Layer } from "effect";
import { bodyLimit } from "hono/body-limit";
import type { Context, Hono } from "hono";
import { z } from "zod";

import { CoreApiError } from "../api-errors";
import { scheduleBackgroundWork } from "../background-continuation";
import type { IdempotentResult } from "../core-types";
import { fromPromise } from "../effect/route";
import { runRouteEffect } from "../effect/runtime";
import type { ApiBindingServices, ApiWorkerEnvironment } from "../bindings";
import type { ApiWorkerEnv } from "../env";
import {
  conditionalJsonResponse,
  idempotencyHeaders,
  jsonResponse,
  noContentResponse,
} from "../responses";
import {
  objectShape,
  NoContentResult,
  RedirectTo,
  VerbatimJson,
  type MutationOperation,
  type QueryOperation,
  type StrictJson,
} from "./operation";
import { jsonBody, rejectUnknownKeys, sharedIdempotencyKey } from "./request";

export type MutationResult<Success> = [Success] extends [undefined]
  ? { replayed: boolean; value?: undefined }
  : IdempotentResult<Success>;

type GuardFailure = CoreApiError | DatabaseError;

const noStoreHeaders = { "Cache-Control": "no-store" };
const codeOverride = z.enum(["invalid_request", "invalid_range", "operator_confirmation_required"]);

type ValidationCode = "invalid_request" | "validation_error" | "invalid_operator_resolution";

const pathParameterPattern = /\{(\w+)\}/g;
const snakeSeparatorPattern = /_(\w)/g;

function honoParameter(name: string): string {
  return name.replace(snakeSeparatorPattern, (_match, letter: string) => letter.toUpperCase());
}

function honoPath(path: string, base = "/api/v1"): string {
  return `${base}${path.replace(pathParameterPattern, (_match, name: string) => `:${honoParameter(name)}`)}`;
}

function invalidInput(error: z.ZodError, code: ValidationCode, order: readonly string[] = []) {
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
  code: ValidationCode,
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

async function strictJsonBody(
  c: Context<ApiWorkerEnvironment>,
  strict: StrictJson,
): ReturnType<typeof jsonBody> {
  if (c.req.header("Content-Type")?.split(";", 1)[0] !== "application/json") {
    throw new CoreApiError(415, "unsupported_media_type", strict.unsupportedMedia);
  }
  try {
    const value: unknown = await c.req.json();
    if (!Predicate.isObject(value)) {
      throw new TypeError("body is not an object");
    }
    return value;
  } catch {
    throw new CoreApiError(400, strict.invalid.code, strict.invalid.message);
  }
}

async function readBody<Params, Body>(
  c: Context<ApiWorkerEnvironment>,
  operation: MutationOperation<Params, Body>,
  params: Params,
): Promise<Body> {
  const schema = operation.body instanceof z.ZodType ? operation.body : operation.body(params);
  const { strictJson } = operation;
  const body =
    schema instanceof z.ZodUndefined
      ? undefined
      : strictJson
        ? await strictJsonBody(c, strictJson)
        : await jsonBody(c, Boolean(operation.bodyOptional || operation.blankBody));
  const unprocessable = operation.unprocessableBody;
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
  if (strictJson) return parseInput(schema, body, strictJson.invalid.code);
  const shape = objectShape(schema);
  if (body && shape) rejectUnknownKeys(body, Object.keys(shape.shape));
  return parseInput(schema, body, "validation_error");
}

function readKey(c: Context<ApiWorkerEnvironment>, operation: MutationOperation): string {
  if (operation.keyless) return "";
  const rule = operation.strictJson?.key ?? sharedIdempotencyKey;
  const key = rule.safeParse(c.req.header("Idempotency-Key") ?? "");
  if (key.success) return key.data;
  throw new CoreApiError(
    400,
    "idempotency_key_required",
    key.error.issues[0]?.message ?? "A valid Idempotency-Key is required.",
  );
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

interface QueryHooks<Params, Success, Failure, R> extends QueryGuards<
  Params,
  ApiBindingServices | RequestContext | R
> {
  readonly onInvalidQuery?: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
  ) => Effect.Effect<
    Success | RedirectTo | VerbatimJson,
    Failure,
    ApiBindingServices | RequestContext | R
  >;
  readonly settleInBackground?: boolean;
}

export function registerQuery<Params, Success, Query, Failure, R = never>(
  app: Hono<ApiWorkerEnvironment>,
  operation: QueryOperation<Params, Success, Query>,
  handle: (
    c: Context<ApiWorkerEnvironment>,
    params: Params,
    query: Query,
  ) => Effect.Effect<
    Success | RedirectTo | VerbatimJson,
    Failure,
    ApiBindingServices | RequestContext | R
  >,
  resolveLayer?: (env: ApiWorkerEnv) => Layer.Layer<R, never, ApiBindingServices>,
  hooks: QueryHooks<Params, Success, Failure, R> = {},
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path, operation.base), (c) => {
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

// Signed provider webhooks verify over the raw bytes, so this seam reads the
// body as text instead of parsed JSON and caps its size.
export function registerRawWebhookPost(
  app: Hono<ApiWorkerEnvironment>,
  path: string,
  handle: (c: Context<ApiWorkerEnvironment>, rawBody: string) => Promise<Response>,
): void {
  app.use(path, bodyLimit({ maxSize: 1024 * 1024 }));
  app.post(path, async (c) => handle(c, await c.req.text()));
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
    ApiBindingServices | RequestContext | R
  >,
  resolveLayer?: (env: ApiWorkerEnv) => Layer.Layer<R, never, ApiBindingServices>,
  guards: MutationGuards<Params, Body, ApiBindingServices | RequestContext | R> = {},
): void {
  app.on(operation.method.toUpperCase(), honoPath(operation.path, operation.base), (c) =>
    runRouteEffect(
      c,
      Effect.gen(function* () {
        if (guards.before) yield* guards.before(c);
        const params = yield* fromPromise(() => readParams(c, operation.path, operation.params));
        const body = yield* fromPromise(() => readBody(c, operation, params));
        if (guards.beforeKey) yield* guards.beforeKey(c, { body, params });
        const key = yield* fromPromise(() => readKey(c, operation));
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
