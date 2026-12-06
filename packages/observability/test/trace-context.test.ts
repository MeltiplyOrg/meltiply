import { describe, expect, it } from "vite-plus/test";

import {
  continueTraceContext,
  formatTraceparent,
  parseTraceparent,
  startTraceContext,
} from "../src/trace-context";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT = "00f067aa0ba902b7";
const VALID = `00-${TRACE}-${PARENT}-01`;
const HEX16 = /^[\da-f]{16}$/;
const HEX32 = /^[\da-f]{32}$/;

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

describe("startTraceContext", () => {
  it("continues the incoming trace with a fresh child span", () => {
    const started = startTraceContext(VALID);

    expect(started).toEqual({
      parentSpanId: PARENT,
      spanId: expect.stringMatching(HEX16),
      traceFlags: "01",
      traceId: TRACE,
    });
    expect(formatTraceparent(started)).toMatch(/^00-/);
  });

  it("starts a valid root trace without an incoming parent", () => {
    const started = startTraceContext(null);

    expect(started.traceId).toMatch(HEX32);
    expect(started.spanId).toMatch(HEX16);
    expect(started.traceFlags).toEqual("01");
    expect(started.parentSpanId).toBeUndefined();
  });
});

describe("trace context carriers", () => {
  it("creates nested child carriers", () => {
    const parent = continueTraceContext(VALID);
    const child = continueTraceContext(formatTraceparent(parent));

    expect(child.traceId).toEqual(TRACE);
    expect(child.parentSpanId).toEqual(parent.spanId);
    expect(child.spanId).not.toEqual(parent.spanId);
  });
});
