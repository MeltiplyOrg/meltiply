import http from "k6/http";
import { check, group, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const baseUrl = (__ENV.BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const authToken = (__ENV.K6_AUTH_TOKEN || "").trim();
const vus = Number(__ENV.MELTIPLY_K6_VUS || "5");
const duration = __ENV.MELTIPLY_K6_DURATION || "30s";

// The analytics cohort endpoints require an RFC3339 start/end window
// (workers/api/src/contract/analytics.ts cohortShape, max range 366 days).
// A fixed trailing 30-day window keeps every baseline run comparable.
const windowEnd = new Date();
const windowStart = new Date(windowEnd.getTime() - 30 * 24 * 60 * 60 * 1000);
const windowQuery =
  `start=${encodeURIComponent(windowStart.toISOString())}` +
  `&end=${encodeURIComponent(windowEnd.toISOString())}`;

const checkFailures = new Rate("meltiply_check_failures");
const summaryDuration = new Trend("meltiply_analytics_summary_duration", true);
const dashboardDuration = new Trend("meltiply_analytics_dashboard_duration", true);

// Without a token the scenario still measures the authenticated endpoints'
// 401 boundary; with K6_AUTH_TOKEN it measures the real read paths.
const expected = http.expectedStatuses(authToken ? 200 : 401);

export const options = {
  scenarios: {
    analytics_reads: {
      duration,
      executor: "constant-vus",
      gracefulStop: "5s",
      vus: Number.isFinite(vus) && vus > 0 ? vus : 5,
    },
  },
  thresholds: {
    checks: ["rate>0.99"],
    meltiply_check_failures: ["rate<0.01"],
    "http_req_duration{name:analytics_summary}": ["p(95)<1500", "p(99)<3000"],
    "http_req_duration{name:analytics_dashboard}": ["p(95)<1500", "p(99)<3000"],
    "http_req_duration{name:analytics_posts}": ["p(95)<1500", "p(99)<3000"],
    meltiply_analytics_summary_duration: ["p(95)<1500"],
    meltiply_analytics_dashboard_duration: ["p(95)<1500"],
    http_req_failed: ["rate<0.05"],
  },
};

function tagged(name, params = {}) {
  return {
    ...params,
    tags: { ...(params.tags || {}), name },
    headers: {
      ...(params.headers || {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
  };
}

export default function analyticsLocalScenario() {
  group("analytics cohort reads", () => {
    const summary = http.get(
      `${baseUrl}/api/v1/analytics?${windowQuery}`,
      tagged("analytics_summary", { responseCallback: expected, timeout: "6s" }),
    );
    summaryDuration.add(summary.timings.duration);
    const summaryOk = check(summary, {
      "analytics summary responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!summaryOk);

    const dashboard = http.get(
      `${baseUrl}/api/v1/analytics/dashboard?${windowQuery}`,
      tagged("analytics_dashboard", { responseCallback: expected, timeout: "6s" }),
    );
    dashboardDuration.add(dashboard.timings.duration);
    const dashboardOk = check(dashboard, {
      "analytics dashboard responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!dashboardOk);

    const posts = http.get(
      `${baseUrl}/api/v1/analytics/posts?${windowQuery}&metric=views&limit=10&offset=0`,
      tagged("analytics_posts", { responseCallback: expected, timeout: "6s" }),
    );
    const postsOk = check(posts, {
      "analytics posts responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!postsOk);
  });

  sleep(0.25);
}

export function handleSummary(data) {
  const pick = (name) => data.metrics[`http_req_duration{name:${name}}`]?.values ?? {};
  const summary = {
    analytics_dashboard_p95: pick("analytics_dashboard")["p(95)"] ?? null,
    analytics_posts_p95: pick("analytics_posts")["p(95)"] ?? null,
    analytics_summary_p95: pick("analytics_summary")["p(95)"] ?? null,
    checks_failed: data.metrics.checks?.values.fails ?? 0,
    checks_rate: data.metrics.checks?.values.rate ?? null,
    http_req_failed_rate: data.metrics.http_req_failed?.values.rate ?? null,
    http_reqs: data.metrics.http_reqs?.values.count ?? 0,
    iterations: data.metrics.iterations?.values.count ?? 0,
    scenario: "analytics",
  };
  return {
    stdout: `${JSON.stringify({ meltiply_k6_summary: summary }, null, 2)}\n`,
  };
}
