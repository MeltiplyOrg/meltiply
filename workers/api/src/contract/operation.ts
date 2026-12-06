import { z } from "zod";

export const noInput = z.undefined();

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 502 | 503;

type RedirectStatus = 302 | 307;

interface InlineHeader {
  readonly type: "string";
  readonly const?: string;
}

interface Operation<Params, Success> {
  readonly path: `/${string}`;
  readonly operationId: string;
  readonly summary: string;
  readonly description?: string;
  readonly params: z.ZodType<Params>;
  readonly success: { readonly description: string; readonly schema: z.ZodType<Success> };
  readonly responseHeaders?: Readonly<Record<string, string | InlineHeader>>;
  readonly noStore?: boolean;
  readonly public?: boolean;
  readonly errors: readonly ErrorStatus[];
}

export interface QueryOperation<
  Params = unknown,
  Success = unknown,
  Query = unknown,
> extends Operation<Params, Success> {
  readonly method: "get";
  readonly status: 200 | RedirectStatus;
  readonly query: z.ZodType<Query>;
  readonly queryComponents?: Readonly<Record<string, string>>;
  readonly validationOrder?: readonly string[];
  readonly blankQuery?: readonly string[];
  readonly conditional?: boolean;
  readonly redirect?: { readonly status: RedirectStatus; readonly description: string };
}

export interface MutationOperation<
  Params = unknown,
  Body = unknown,
  Success = unknown,
> extends Operation<Params, Success> {
  readonly method: "delete" | "patch" | "post" | "put";
  readonly status: 200 | 201 | 202 | 204;
  readonly body: z.ZodType<Body>;
  readonly bodyOptional?: boolean;
  readonly unprocessableBody?: { readonly message?: string };
  readonly alsoNoContent?: { readonly description: string };
}

export interface RouteFamily {
  readonly tag: string;
  readonly prefix: `/${string}`;
  readonly additionalPrefixes?: readonly `/${string}`[];
  readonly pathParameters: Readonly<Record<string, string>>;
  readonly inlinePathParameters?: readonly string[];
  readonly workspaceFirst?: boolean;
  readonly externalSchemas?: readonly string[];
  readonly operations: readonly (QueryOperation | MutationOperation)[];
}

export function objectShape(schema: z.core.$ZodType): z.ZodObject | undefined {
  if (schema instanceof z.ZodObject) return schema;
  if (schema instanceof z.ZodPipe) return objectShape(schema.out);
  return undefined;
}

export function defineQuery<Params, Success, Query>(
  operation: QueryOperation<Params, Success, Query>,
): QueryOperation<Params, Success, Query> {
  return operation;
}

export class RedirectTo {
  constructor(readonly location: string) {}
}

export class NoContentResult {
  constructor(readonly wasReplayed: boolean) {}
}

export function defineMutation<Params, Body, Success>(
  operation: MutationOperation<Params, Body, Success>,
): MutationOperation<Params, Body, Success> {
  return operation;
}
