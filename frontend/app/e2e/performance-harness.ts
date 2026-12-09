import type { Page } from "@playwright/test";

export interface JourneyMetrics {
  apiMs: number;
  cls: number;
  elapsedMs: number;
  fcpMs: number;
  inpCount: number;
  inpMs: number;
  lcpMs: number;
  longTaskMs: number;
  resourceBytes: number;
}

export interface JourneyBudget {
  apiMs: number;
  cls: number;
  elapsedMs: number;
  fcpMs?: number;
  inpMs?: number;
  lcpMs?: number;
  longTaskMs: number;
}

export function withinBudget(metrics: JourneyMetrics, budget: JourneyBudget): boolean {
  // Optional web-vital budgets fail closed when the metric was never
  // observed (0 means the observer did not fire, not an instant paint).
  const withinOptional = (value: number, limit: number | undefined) =>
    limit === undefined || (value > 0 && value <= limit);
  return (
    metrics.elapsedMs <= budget.elapsedMs &&
    metrics.apiMs <= budget.apiMs &&
    metrics.longTaskMs <= budget.longTaskMs &&
    metrics.cls <= budget.cls &&
    withinOptional(metrics.fcpMs, budget.fcpMs) &&
    withinOptional(metrics.lcpMs, budget.lcpMs) &&
    withinOptional(metrics.inpMs, budget.inpMs)
  );
}

export function typedContentMatches(actual: string, expected: string): boolean {
  return actual === expected;
}

export async function installPerformanceCollector(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Collector = {
      apiMs: number;
      cls: number;
      fcpMs: number;
      inpCount: number;
      inpMs: number;
      lcpMs: number;
      longTaskMs: number;
      resourceBytes: number;
    };
    const target = window as Window & { __meltiplyPerf?: Collector };
    const fresh = (): Collector => ({
      apiMs: 0,
      cls: 0,
      fcpMs: 0,
      inpCount: 0,
      inpMs: 0,
      lcpMs: 0,
      longTaskMs: 0,
      resourceBytes: 0,
    });
    target.__meltiplyPerf = fresh();
    const observe = (type: string, callback: (entry: PerformanceEntry) => void) => {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) callback(entry);
        }).observe({ type, buffered: true });
      } catch {
        return;
      }
    };
    observe("layout-shift", (entry) => {
      const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
      if (!shift.hadRecentInput) target.__meltiplyPerf!.cls += shift.value ?? 0;
    });
    observe("longtask", (entry) => {
      target.__meltiplyPerf!.longTaskMs += entry.duration;
    });
    observe("paint", (entry) => {
      if (entry.name === "first-contentful-paint") {
        target.__meltiplyPerf!.fcpMs = entry.startTime;
      }
    });
    observe("largest-contentful-paint", (entry) => {
      target.__meltiplyPerf!.lcpMs = Math.max(target.__meltiplyPerf!.lcpMs, entry.startTime);
    });
    // INP proxy: worst duration of every event-timing entry, so a fast
    // interaction reads as a small positive number instead of 0 (which
    // budgeted checks treat as "never observed"). inpCount separately
    // counts slow interactions at or above the 40 ms threshold. The strict
    // INP metric additionally filters by interaction attribution; this
    // collector keeps the raw worst duration so regressions stay visible
    // without a CDP session.
    observe("event", (entry) => {
      target.__meltiplyPerf!.inpMs = Math.max(target.__meltiplyPerf!.inpMs, entry.duration);
      if (entry.duration >= 40) {
        target.__meltiplyPerf!.inpCount += 1;
      }
    });
    observe("resource", (entry) => {
      const resource = entry as PerformanceResourceTiming;
      if (resource.name.includes("/api/v1/")) {
        target.__meltiplyPerf!.apiMs += resource.duration;
      }
      if (entry.entryType === "resource") {
        target.__meltiplyPerf!.resourceBytes += resource.transferSize ?? 0;
      }
    });
  });
}

export async function measureJourney(
  page: Page,
  action: () => Promise<void>,
): Promise<JourneyMetrics> {
  await page.evaluate(() => {
    const target = window as Window & {
      __meltiplyPerf?: {
        apiMs: number;
        cls: number;
        fcpMs: number;
        inpCount: number;
        inpMs: number;
        lcpMs: number;
        longTaskMs: number;
        resourceBytes: number;
      };
    };
    if (target.__meltiplyPerf) {
      target.__meltiplyPerf = {
        apiMs: 0,
        cls: 0,
        fcpMs: 0,
        inpCount: 0,
        inpMs: 0,
        lcpMs: 0,
        longTaskMs: 0,
        resourceBytes: 0,
      };
    }
  });
  const started = Date.now();
  await action();
  const elapsedMs = Date.now() - started;
  const metrics = await page.evaluate(async () => {
    // Let buffered PerformanceObserver deliveries (event timing, LCP)
    // land before snapshotting; a fast action can finish before the
    // browser delivers the entries for its own interactions. The timeout
    // covers throttled rAF on background pages.
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      requestAnimationFrame(() => requestAnimationFrame(done));
      setTimeout(done, 250);
    });
    const target = window as Window & {
      __meltiplyPerf?: {
        apiMs: number;
        cls: number;
        fcpMs: number;
        inpCount: number;
        inpMs: number;
        lcpMs: number;
        longTaskMs: number;
        resourceBytes: number;
      };
    };
    return (
      target.__meltiplyPerf ?? {
        apiMs: 0,
        cls: 0,
        fcpMs: 0,
        inpCount: 0,
        inpMs: 0,
        lcpMs: 0,
        longTaskMs: 0,
        resourceBytes: 0,
      }
    );
  });
  return { ...metrics, elapsedMs };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

export function medianMetrics(samples: readonly JourneyMetrics[]): JourneyMetrics {
  return {
    apiMs: median(samples.map((sample) => sample.apiMs)),
    cls: median(samples.map((sample) => sample.cls)),
    elapsedMs: median(samples.map((sample) => sample.elapsedMs)),
    fcpMs: median(samples.map((sample) => sample.fcpMs)),
    // inpMs is already a per-journey worst interaction; the median across
    // repetitions is the typical worst interaction, not a pooled INP.
    inpCount: median(samples.map((sample) => sample.inpCount)),
    inpMs: median(samples.map((sample) => sample.inpMs)),
    lcpMs: median(samples.map((sample) => sample.lcpMs)),
    longTaskMs: median(samples.map((sample) => sample.longTaskMs)),
    resourceBytes: median(samples.map((sample) => sample.resourceBytes)),
  };
}
