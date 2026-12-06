import { describe, expect, it } from "vite-plus/test";

import { formatTraceparent, parseTraceparent } from "../src/trace-context";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT = "00f067aa0ba902b7";
const VALID = `00-${TRACE}-${PARENT}-01`;

describe("parseTraceparent", () => {
  it("a valid version-zero traceparent", () => {
    expect(parseTraceparent(VALID)).toEqual({
      spanId: PARENT,
      traceFlags: "01",
      traceId: TRACE,
    });
  });

  it.each([
    ["no value", undefined],
    ["the wrong version", `01-${TRACE}-${PARENT}-01`],
    ["a zero trace ID", `00-${"0".repeat(32)}-${PARENT}-01`],
    ["a zero parent span ID", `00-${TRACE}-${"0".repeat(16)}-01`],
    ["extra fields", `${VALID}-extra`],
  ])("%s", (_example, value) => {
    expect(parseTraceparent(value)).toBeNull();
  });
});

describe("formatTraceparent", () => {
  it("serializes a parsed carrier without altering its identifiers", () => {
    const parsed = parseTraceparent(VALID);
    expect(parsed && formatTraceparent(parsed)).toEqual(VALID);
  });
});
