import { Predicate } from "effect";
import { isUuid } from "@meltiply/domain";
import type { Context } from "hono";

import { CoreApiError } from "./api-errors";
import type { ApiWorkerEnvironment } from "./env";

export const controlCharactersPattern = /[\x00-\x1F\x7F]/;
export const unsafePostTextPattern = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const integerPattern = /^\d+$/;

export const OAUTH_ROUTING_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const JSON_BODY_MAXIMUM_BYTES = 512 * 1024;

export function uuidParam(value: string, name: string): string {
  if (!isUuid(value)) {
    throw new CoreApiError(400, "invalid_request", `${name} must be a valid UUID.`);
  }
  return value;
}

export function integerParam(
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value === "") return fallback;
  if (!integerPattern.test(value)) {
    throw new CoreApiError(400, "invalid_request", `${name} must be an integer.`);
  }
  const parsed = Number(value);
  if (parsed < minimum || parsed > maximum) {
    throw new CoreApiError(
      400,
      "invalid_request",
      `${name} must be between ${minimum} and ${maximum}.`,
    );
  }
  return parsed;
}

export function isRfc3339(value: string): boolean {
  return RFC3339_PATTERN.test(value) && !Number.isNaN(new Date(value).getTime());
}

export function idempotencyKey(c: Context<ApiWorkerEnvironment>): string {
  const key = c.req.header("Idempotency-Key")?.trim() ?? "";
  if (!key || key.length > 200) {
    throw new CoreApiError(
      400,
      "idempotency_key_required",
      "A non-empty Idempotency-Key of at most 200 characters is required.",
    );
  }
  return key;
}

async function readBoundedJsonBody(request: Request): Promise<string> {
  const declaredLengthHeader = request.headers.get("Content-Length");
  if (declaredLengthHeader !== null) {
    const declaredLength = Number(declaredLengthHeader);
    if (
      !Number.isSafeInteger(declaredLength) ||
      declaredLength < 0 ||
      declaredLength > JSON_BODY_MAXIMUM_BYTES
    ) {
      throw new CoreApiError(
        413,
        "payload_too_large",
        "The request body exceeds the 512 KiB limit.",
      );
    }
  }
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > JSON_BODY_MAXIMUM_BYTES) {
    throw new CoreApiError(413, "payload_too_large", "The request body exceeds the 512 KiB limit.");
  }
  return body;
}

export async function jsonBody(
  c: Context<ApiWorkerEnvironment>,
  optional = false,
): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readBoundedJsonBody(c.req.raw);
  } catch (cause) {
    if (cause instanceof CoreApiError) throw cause;
    throw new CoreApiError(400, "invalid_request", "The request body must be valid JSON.");
  }
  try {
    if (optional && !raw.trim()) return {};
    const value: unknown = JSON.parse(raw);
    if (!Predicate.isObject(value)) {
      throw new TypeError("body is not an object");
    }
    return value;
  } catch {
    throw new CoreApiError(400, "invalid_request", "The request body must be valid JSON.");
  }
}

export function onlyKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedKeys = new Set(allowed);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    throw new CoreApiError(400, "validation_error", "The request contains an unknown field.");
  }
}

export function stringField(body: Record<string, unknown>, name: string): string {
  if (typeof body[name] !== "string") {
    throw new CoreApiError(400, "validation_error", `${name} must be a string.`);
  }
  return body[name];
}

export function workspaceNameValue(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new CoreApiError(400, "validation_error", `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 200 || controlCharactersPattern.test(trimmed)) {
    throw new CoreApiError(
      400,
      "validation_error",
      `${field} must contain 1 to 200 characters without control characters.`,
    );
  }
  return trimmed;
}

export function optionalStringField(
  body: Record<string, unknown>,
  name: string,
): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") {
    throw new CoreApiError(400, "validation_error", `${name} must be a string or null.`);
  }
  return value;
}

export function textParam(
  value: string | undefined,
  name: string,
  maximumLength: number,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > maximumLength || controlCharactersPattern.test(trimmed)) {
    throw new CoreApiError(
      400,
      "invalid_request",
      `${name} must contain at most ${maximumLength} non-control characters.`,
    );
  }
  return trimmed;
}
