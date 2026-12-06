import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import {
  integerParam,
  isRfc3339,
  onlyKeys,
  optionalStringField,
  stringField,
  textParam,
  uuidParam,
  workspaceNameValue,
} from "../src/validation";

const UUID_1 = "00000000-0000-4000-8000-000000000001";

function thrownBy(call: () => void): Error | undefined {
  try {
    call();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  return undefined;
}

describe("textParam, uuidParam, integerParam", () => {
  it.each([
    ["trimmed value", "  member.role_changed  ", "member.role_changed"],
    ["blank string", "   ", undefined],
    ["undefined", undefined, undefined],
  ])("textParam %s", (_example, value, expected) => {
    expect(textParam(value, "action", 100)).toEqual(expected);
  });

  it.each([
    ["over length ceiling", "a".repeat(101)],
    ["newline control char", "member\nrole"],
    ["null control char", "member\u0000role"],
  ])("textParam rejects %s", (_example, value) => {
    expect(thrownBy(() => textParam(value, "q", 100))).toEqual(
      new CoreApiError(
        400,
        "invalid_request",
        "q must contain at most 100 non-control characters.",
      ),
    );
  });

  it("uuidParam accepts a valid UUID and rejects malformed input", () => {
    expect(uuidParam(UUID_1, "id")).toEqual(UUID_1);
    expect(thrownBy(() => uuidParam("not-a-uuid", "id"))).toEqual(
      new CoreApiError(400, "invalid_request", "id must be a valid UUID."),
    );
  });

  it.each([
    ["undefined falls back", undefined, 10],
    ["empty falls back", "", 10],
    ["minimum bound", "1", 1],
    ["maximum bound", "50", 50],
  ])("integerParam %s", (_example, value, expected) => {
    expect(integerParam(value, "limit", 10, 1, 50)).toEqual(expected);
  });

  it.each([
    ["non-integer", "1.5", "limit must be an integer."],
    ["below minimum", "0", "limit must be between 1 and 50."],
    ["above maximum", "51", "limit must be between 1 and 50."],
  ])("integerParam rejects %s", (_example, value, message) => {
    expect(thrownBy(() => integerParam(value, "limit", 10, 1, 50))).toEqual(
      new CoreApiError(400, "invalid_request", message),
    );
  });
});

describe("isRfc3339", () => {
  it("parses RFC3339 timestamps", () => {
    expect(isRfc3339("2026-01-15T10:30:00Z")).toBe(true);
  });

  it.each([
    ["a bare date", "2026-01-15"],
    ["an impossible month", "2026-99-01T00:00:00Z"],
    ["a time without an offset", "2026-01-15T10:30:00"],
  ])("isRfc3339 rejects %s", (_example, value) => {
    expect(isRfc3339(value)).toBe(false);
  });
});

describe("body field validators", () => {
  it("onlyKeys rejects unknown keys", () => {
    expect(onlyKeys({ a: 1 }, ["a", "b"])).toEqual(undefined);
    expect(thrownBy(() => onlyKeys({ a: 1, extra: true }, ["a"]))).toEqual(
      new CoreApiError(400, "validation_error", "The request contains an unknown field."),
    );
  });

  it("the workspace name validator enforces allowed formats", () => {
    expect(workspaceNameValue("  Acme  ", "name")).toEqual("Acme");
    expect(thrownBy(() => workspaceNameValue(" ", "name"))).toEqual(
      new CoreApiError(
        400,
        "validation_error",
        "name must contain 1 to 200 characters without control characters.",
      ),
    );
  });

  it("scalar field validators enforce types", () => {
    expect(stringField({ a: "ok" }, "a")).toEqual("ok");
    expect(optionalStringField({ a: null }, "a")).toEqual(null);
  });
});
