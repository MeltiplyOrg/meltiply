import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import {
  integerQuery,
  postText,
  rfc3339,
  textQuery,
  workspaceName,
} from "../src/contract/fields";
import { rejectUnknownKeys, sharedIdempotencyKey } from "../src/contract/request";
import { z } from "zod";

const limitSchema = integerQuery("limit", { minimum: 1, maximum: 50 }, z.int().min(1).max(50).default(10));

describe("contract field primitives", () => {
  it.each([
    ["trimmed value", "  member.role_changed  ", "member.role_changed"],
    ["blank string", "   ", undefined],
    ["undefined", undefined, undefined],
  ])("textQuery %s", (_example, value, expected) => {
    expect(textQuery("action", 100).parse(value)).toEqual(expected);
  });

  it.each([
    ["over length ceiling", "a".repeat(101)],
    ["newline control char", "member\nrole"],
    ["null control char", "member\u0000role"],
  ])("textQuery rejects %s", (_example, value) => {
    const parsed = textQuery("q", 100).safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(
      "q must contain at most 100 non-control characters.",
    );
  });

  it.each([
    ["undefined falls back", undefined, 10],
    ["minimum bound", "1", 1],
    ["maximum bound", "50", 50],
  ])("integerQuery %s", (_example, value, expected) => {
    expect(limitSchema.parse(value)).toEqual(expected);
  });

  it.each([
    ["non-integer", "1.5", "limit must be an integer."],
    ["below minimum", "0", "limit must be between 1 and 50."],
    ["above maximum", "51", "limit must be between 1 and 50."],
  ])("integerQuery rejects %s", (_example, value, message) => {
    const parsed = limitSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(message);
  });

  it("rfc3339 accepts valid timestamps and rejects invalid ones", () => {
    const schema = rfc3339("scheduled_at");
    expect(schema.parse("2026-01-15T10:30:00Z")).toBe("2026-01-15T10:30:00Z");
    for (const bad of ["2026-01-15", "2026-99-01T00:00:00Z", "2026-01-15T10:30:00"]) {
      expect(schema.safeParse(bad).success).toBe(false);
    }
  });

  it("postText permits newlines/tabs while rejecting unsafe control chars", () => {
    const schema = postText("body");
    expect(schema.parse("Line 1\n\tLine 2")).toBe("Line 1\n\tLine 2");
    expect(schema.safeParse("bad\u0000text").success).toBe(false);
  });

  it("workspaceName trims and enforces control-character and length bounds", () => {
    const schema = workspaceName("name");
    expect(schema.parse("  Acme  ")).toBe("Acme");
    const blank = schema.safeParse("   ");
    expect(blank.success).toBe(false);
    expect(blank.error?.issues[0]?.message).toBe(
      "name must contain 1 to 200 characters without control characters.",
    );
  });

  it("rejectUnknownKeys rejects extra keys and sharedIdempotencyKey trims 1-200 chars", () => {
    expect(() => rejectUnknownKeys({ a: 1 }, ["a", "b"])).not.toThrow();
    expect(() => rejectUnknownKeys({ a: 1, extra: true }, ["a"])).toThrow(
      new CoreApiError(400, "validation_error", "The request contains an unknown field."),
    );
    expect(sharedIdempotencyKey.parse("  key-1  ")).toBe("key-1");
    expect(sharedIdempotencyKey.safeParse("   ").success).toBe(false);
    expect(sharedIdempotencyKey.safeParse("x".repeat(201)).success).toBe(false);
  });
});
