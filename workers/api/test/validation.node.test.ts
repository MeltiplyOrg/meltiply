import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import {
  analyticsFormatParam,
  analyticsMetricParam,
  booleanParam,
  dateRange,
  enumParam,
  integerParam,
  isRfc3339,
  onlyKeys,
  optionalDateParam,
  optionalStringField,
  platformParam,
  REPLY_STATUS_VALUES,
  stringField,
  textParam,
  uuidParam,
  validateDateSpan,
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

describe("enumParam and platformParam", () => {
  it.each([
    ["reply status", "replied", "reply_status", REPLY_STATUS_VALUES, "replied"],
    ["undefined", undefined, "reply_status", REPLY_STATUS_VALUES, undefined],
    ["empty string", "", "reply_status", REPLY_STATUS_VALUES, undefined],
  ])("accepts %s", (_example, value, name, allowed, expected) => {
    expect(enumParam(value, name, allowed as ReadonlySet<string>)).toEqual(expected);
  });

  it("rejects values outside the enum set", () => {
    expect(thrownBy(() => enumParam("unknown", "status", REPLY_STATUS_VALUES))).toEqual(
      new CoreApiError(400, "invalid_request", "status is invalid."),
    );
  });

  it("accepts a canonical platform", () => {
    expect(platformParam("tiktok")).toEqual("tiktok");
  });

  it("rejects an unsupported platform", () => {
    expect(thrownBy(() => platformParam("unknown"))).toEqual(
      new CoreApiError(400, "invalid_request", "The platform is not supported."),
    );
  });
});

describe("analyticsMetricParam and analyticsFormatParam", () => {
  it.each([
    ["omitted metric defaults to views", undefined, "views"],
    ["empty metric defaults to views", "", "views"],
    ["explicit likes metric", "likes", "likes"],
  ])("%s", (_example, value, expected) => {
    expect(analyticsMetricParam(value)).toEqual(expected);
  });

  it.each(["unknown", "toString", "constructor"])("rejects invalid metric %s", (value) => {
    expect(thrownBy(() => analyticsMetricParam(value))).toEqual(
      new CoreApiError(400, "invalid_request", "metric is invalid."),
    );
  });

  it.each([
    ["omitted format", undefined, undefined],
    ["empty format", "", undefined],
    ["video format", "video", "video"],
  ])("%s", (_example, value, expected) => {
    expect(analyticsFormatParam(value)).toEqual(expected);
  });

  it.each(["unknown", "toString"])("rejects invalid format %s", (value) => {
    expect(thrownBy(() => analyticsFormatParam(value))).toEqual(
      new CoreApiError(400, "invalid_request", "format is invalid."),
    );
  });
});

describe("textParam, uuidParam, integerParam, booleanParam", () => {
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

  it.each([
    ["undefined", undefined, undefined],
    ["empty", "", undefined],
    ["true", "true", true],
    ["false", "false", false],
  ])("booleanParam %s", (_example, value, expected) => {
    expect(booleanParam(value, "active")).toEqual(expected);
  });

  it("booleanParam rejects non-boolean text", () => {
    expect(thrownBy(() => booleanParam("yes", "active"))).toEqual(
      new CoreApiError(400, "invalid_request", "active must be true or false."),
    );
  });
});

describe("isRfc3339, optionalDateParam, dateRange, validateDateSpan", () => {
  it("parses RFC3339 timestamps", () => {
    const iso = "2026-01-15T10:30:00Z";
    expect(isRfc3339(iso)).toBe(true);
    expect(optionalDateParam(iso, "since")).toEqual(new Date(iso));
    expect(optionalDateParam(undefined, "since")).toEqual(undefined);
  });

  it.each([
    ["a bare date", "2026-01-15"],
    ["an impossible month", "2026-99-01T00:00:00Z"],
    ["a time without an offset", "2026-01-15T10:30:00"],
  ])("isRfc3339 rejects %s", (_example, value) => {
    expect(isRfc3339(value)).toBe(false);
  });

  it("accepts a range up to maximumDays", () => {
    expect(dateRange("2026-01-01T00:00:00Z", "2026-01-08T00:00:00Z", 7)).toEqual({
      end: new Date("2026-01-08T00:00:00Z"),
      start: new Date("2026-01-01T00:00:00Z"),
    });
  });

  it("rejects a reversed range", () => {
    expect(
      thrownBy(() =>
        validateDateSpan(new Date("2026-01-02T00:00:00Z"), new Date("2026-01-01T00:00:00Z"), 7),
      ),
    ).toEqual(new CoreApiError(400, "invalid_range", "end must be at or after start."));
  });

  it("rejects a range exceeding maximumDays", () => {
    expect(
      thrownBy(() =>
        validateDateSpan(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-09T00:00:00Z"), 7),
      ),
    ).toEqual(new CoreApiError(400, "invalid_range", "The requested range cannot exceed 7 days."));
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
