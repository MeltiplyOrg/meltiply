import { codePointLength, isUuid } from "@meltiply/domain";
import { Predicate } from "effect";
import { z } from "zod";


export type IssueCode = "invalid_range" | "invalid_request" | "operator_confirmation_required";

const integerPattern = /^\d+$/;
const controlCharactersPattern = /[\x00-\x1F\x7F]/;
const unsafePostTextPattern = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isRfc3339(value: string): boolean {
  return RFC3339_PATTERN.test(value) && !Number.isNaN(new Date(value).getTime());
}
export const unknownField = "The request contains an unknown field.";

const requestJson = z.json();

// A plain JSON object as sent: its own keys, which a parsed copy would drop (`__proto__`).
export interface RawObject {
  readonly keys: readonly string[];
  readonly at: (name: string) => RawObject | undefined;
}

const rawObjectOf: z.ZodType<RawObject | undefined> = z.unknown().transform((value) => {
  if (!Predicate.isObject(value)) return undefined;
  return {
    keys: Object.keys(value),
    at: (name) => rawObjectOf.parse(Object.entries(value).find(([key]) => key === name)?.[1]),
  };
});

export function preflight<Schema extends z.ZodType>(
  check: (
    value: z.output<typeof requestJson>,
    report: (message: string, code?: IssueCode) => void,
    raw: RawObject | undefined,
  ) => void,
  schema: Schema,
) {
  return z.preprocess((value, context) => {
    const input = requestJson.safeParse(value);
    check(
      input.success ? input.data : null,
      (message, code) =>
        context.addIssue({
          code: "custom",
          input: value,
          message,
          ...(code ? { params: { code } } : {}),
        }),
      rawObjectOf.parse(value),
    );
    return value;
  }, schema);
}

export function hasUnknownKey(raw: RawObject | undefined, allowed: readonly string[]): boolean {
  return raw?.keys.some((key) => !allowed.includes(key)) ?? false;
}

export function closedObject<Shape extends z.ZodRawShape>(
  object: z.ZodObject<Shape, z.core.$strict>,
  notObject: string,
  structure?: (raw: RawObject, report: (message: string) => void) => void,
) {
  const allowed = Object.keys(object.shape);
  return preflight((_value, report, raw) => {
    if (!raw) report(notObject);
    else if (hasUnknownKey(raw, allowed)) report(unknownField);
    else structure?.(raw, report);
  }, object);
}

export function bodyUuid(name: string) {
  return z
    .string({ error: `${name} must be a string.` })
    .refine(isUuid, { error: `${name} must be a valid UUID.`, params: { code: "invalid_request" } })
    .meta({ format: "uuid" });
}

export function queryUuid(name: string) {
  return z.string().refine(isUuid, `${name} must be a valid UUID.`).meta({ format: "uuid" });
}

export function rfc3339(name: string) {
  const rule = `${name} must be an RFC3339 timestamp.`;
  return z.string({ error: rule }).refine(isRfc3339, rule).meta({ format: "date-time" });
}

export function integerQuery<Documented extends z.ZodType>(
  name: string,
  bounds: { readonly minimum: number; readonly maximum: number },
  documented: Documented,
) {
  return z.preprocess((raw, context) => {
    const text = z.string().safeParse(raw);
    if (!text.success) return raw;
    const report = (message: string) => context.addIssue({ code: "custom", input: raw, message });
    if (!integerPattern.test(text.data)) {
      report(`${name} must be an integer.`);
      return undefined;
    }
    const value = Number(text.data);
    if (value < bounds.minimum || value > bounds.maximum) {
      report(`${name} must be between ${bounds.minimum} and ${bounds.maximum}.`);
    }
    return value;
  }, documented);
}

export function textQuery(name: string, maximum: number, description?: string) {
  const rule = `${name} must contain at most ${maximum} non-control characters.`;
  const documented = z.string().max(maximum);
  return z.preprocess(
    (raw, context) => {
      const text = z.string().safeParse(raw);
      if (!text.success) return raw;
      const trimmed = text.data.trim();
      if (trimmed.length > maximum || controlCharactersPattern.test(trimmed)) {
        context.addIssue({ code: "custom", input: raw, message: rule });
      }
      return trimmed === "" ? undefined : trimmed;
    },
    (description ? documented.meta({ description }) : documented).optional(),
  );
}

export function booleanQuery(name: string) {
  return z.preprocess((raw, context) => {
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw !== undefined) {
      context.addIssue({ code: "custom", input: raw, message: `${name} must be true or false.` });
    }
    return undefined;
  }, z.boolean().optional());
}

export const brandProfileIdQuery = queryUuid("brand_profile_id")
  .meta({
    description:
      "Restricts the result to one Brand Profile. When omitted, the operation\nreturns the workspace-wide aggregate across all active Brand Profiles\n(the read-only All Brand Profiles view).\n",
    format: "uuid",
  })
  .optional();

export const limitQuery = integerQuery(
  "limit",
  { maximum: 100, minimum: 1 },
  z.int().min(1).max(100).default(20),
);

export const offsetQuery = integerQuery(
  "offset",
  { maximum: 1_000_000, minimum: 0 },
  z.int().min(0).default(0),
);

export function nullableText(name: string) {
  return z.string({ error: `${name} must be a string or null.` }).nullable();
}

export function postTitle(name: string) {
  const rule = `${name} must be a string of at most 200 characters.`;
  return z
    .string({ error: rule })
    .refine((value) => value.length <= 200 && !controlCharactersPattern.test(value), rule)
    .meta({ maxLength: 200 })
    .trim();
}

export function postText(name: string) {
  const rule = `${name} must be a string of at most 10000 characters.`;
  return z
    .string({ error: rule })
    .refine((value) => codePointLength(value) <= 10_000, rule)
    .refine((value) => !unsafePostTextPattern.test(value), rule)
    .meta({ maxLength: 10_000 });
}

export function uuidList(name: string) {
  const rule = `${name} must be an array of valid UUIDs.`;
  return z
    .array(z.string({ error: rule }).refine(isUuid, rule).meta({ format: "uuid" }), { error: rule })
    .refine((ids) => new Set(ids).size === ids.length, `${name} must not repeat an asset.`)
    .meta({ uniqueItems: true });
}

export function stringList(name: string) {
  const rule = `${name} must be an array of strings.`;
  return z.array(z.string({ error: rule }), { error: rule });
}

const day = 24 * 60 * 60 * 1_000;

export function rangeChecks<Value>(
  read: (value: Value) => { readonly start?: string; readonly end?: string },
  path: string,
  maximumDays?: number,
) {
  const span = (value: Value) => {
    const { start, end } = read(value);
    if (start === undefined || end === undefined) return undefined;
    const length = new Date(end).getTime() - new Date(start).getTime();
    return Number.isNaN(length) ? undefined : length;
  };
  const issue = { code: "invalid_range", path } as const;
  return [
    rejectWhen<Value>((value) => (span(value) ?? 0) < 0, {
      ...issue,
      message: "end must be at or after start.",
    }),
    ...(maximumDays === undefined
      ? []
      : [
          rejectWhen<Value>((value) => (span(value) ?? 0) > maximumDays * day, {
            ...issue,
            message: `The requested range cannot exceed ${maximumDays} days.`,
          }),
        ]),
  ];
}

export function rejectWhen<Value>(
  rejected: (value: Value) => boolean,
  issue: { readonly code?: IssueCode; readonly message: string; readonly path: string },
) {
  return z.refine<Value>((value) => !rejected(value), {
    error: issue.message,
    params: issue.code ? { code: issue.code } : {},
    path: [issue.path],
    when: () => true,
  });
}

// A Workspace name: trimmed, 1 to 200 characters, no control characters.
export function workspaceName(field: string) {
  return z
    .string({ error: `${field} must be a string.` })
    .trim()
    .refine(
      (value) => value.length >= 1 && value.length <= 200 && !controlCharactersPattern.test(value),
      `${field} must contain 1 to 200 characters without control characters.`,
    );
}
