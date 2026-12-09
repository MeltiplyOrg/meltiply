import { describe, expect, it } from "vite-plus/test";

import {
  medianMetrics,
  withinBudget,
  type JourneyBudget,
  type JourneyMetrics,
} from "../../e2e/performance-harness";

const budget: JourneyBudget = {
  apiMs: 1_000,
  cls: 0.1,
  elapsedMs: 2_000,
  inpMs: 200,
  lcpMs: 2_500,
  longTaskMs: 500,
};

function metrics(overrides: Partial<JourneyMetrics> = {}): JourneyMetrics {
  return {
    apiMs: 100,
    cls: 0.01,
    elapsedMs: 500,
    fcpMs: 300,
    inpCount: 2,
    inpMs: 80,
    lcpMs: 900,
    longTaskMs: 50,
    resourceBytes: 1_024,
    ...overrides,
  };
}

describe("withinBudget web vitals", () => {
  it("passes when every budgeted metric is observed within budget", () => {
    expect(withinBudget(metrics(), budget)).toBe(true);
  });

  it("fails when a budgeted LCP or INP exceeds its budget", () => {
    expect(withinBudget(metrics({ lcpMs: 2_501 }), budget)).toBe(false);
    expect(withinBudget(metrics({ inpMs: 201 }), budget)).toBe(false);
  });

  it("fails closed when a budgeted metric was never observed", () => {
    expect(withinBudget(metrics({ lcpMs: 0 }), budget)).toBe(false);
    expect(withinBudget(metrics({ inpMs: 0 }), budget)).toBe(false);
  });

  it("ignores web vitals the budget does not set", () => {
    const { inpMs: _inp, lcpMs: _lcp, ...coreBudget } = budget;
    expect(withinBudget(metrics({ inpMs: 0, lcpMs: 0 }), coreBudget)).toBe(true);
  });

  it("passes a fast interaction under the 40 ms threshold", () => {
    // The collector now records the worst duration of every event entry,
    // so a 12 ms interaction is a small positive inpMs, not 0.
    expect(withinBudget(metrics({ inpCount: 0, inpMs: 12 }), budget)).toBe(true);
  });

  it("passes the CI continuation shape: unobserved LCP on an unbudgeted journey", () => {
    // Hosted CI at the previous head: cold sign-in continued the sign-in page load,
    // so LCP stayed 0 while INP observed real interactions. With no lcpMs
    // budget (fresh-load journeys only) that shape passes.
    const { lcpMs: _lcp, ...noLcpBudget } = budget;
    expect(
      withinBudget(metrics({ fcpMs: 0, inpCount: 41, inpMs: 160, lcpMs: 0 }), noLcpBudget),
    ).toBe(true);
  });

  it("passes the CI single-click shape: all-zero vitals on an unbudgeted journey", () => {
    // Hosted CI at the previous head: post-to-media navigation finished in 148 ms
    // with every vital at 0 (no event entry delivered before snapshot).
    // Without an inpMs budget (sustained-input journeys only) it passes.
    const { inpMs: _inp, lcpMs: _lcp, ...noVitalsBudget } = budget;
    expect(
      withinBudget(
        metrics({
          apiMs: 0,
          cls: 0,
          fcpMs: 0,
          inpCount: 0,
          inpMs: 0,
          lcpMs: 0,
          longTaskMs: 0,
          resourceBytes: 0,
        }),
        noVitalsBudget,
      ),
    ).toBe(true);
  });

  it("passes a no-interaction journey only when INP is unbudgeted", () => {
    const { inpMs: _inp, ...noInpBudget } = budget;
    // No clicks or keys happened, so no event entry was ever recorded.
    expect(withinBudget(metrics({ inpCount: 0, inpMs: 0 }), noInpBudget)).toBe(true);
    expect(withinBudget(metrics({ inpCount: 0, inpMs: 0 }), budget)).toBe(false);
  });
});

describe("medianMetrics web vitals", () => {
  it("medians LCP, FCP, and INP across repetitions", () => {
    const median = medianMetrics([
      metrics({ fcpMs: 100, inpCount: 1, inpMs: 50, lcpMs: 800 }),
      metrics({ fcpMs: 300, inpCount: 3, inpMs: 150, lcpMs: 1_200 }),
      metrics({ fcpMs: 200, inpCount: 2, inpMs: 100, lcpMs: 1_000 }),
    ]);
    expect(median.fcpMs).toBe(200);
    expect(median.inpCount).toBe(2);
    expect(median.inpMs).toBe(100);
    expect(median.lcpMs).toBe(1_000);
  });
});
