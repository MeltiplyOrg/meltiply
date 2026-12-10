import http from "k6/http";
import { check, group, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const baseUrl = (__ENV.BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const authToken = (__ENV.K6_AUTH_TOKEN || "").trim();
const vus = Number(__ENV.MELTIPLY_K6_VUS || "5");
const duration = __ENV.MELTIPLY_K6_DURATION || "30s";

const checkFailures = new Rate("meltiply_check_failures");
const postsListDuration = new Trend("meltiply_posts_list_duration", true);
const postsDetailDuration = new Trend("meltiply_posts_detail_duration", true);

// Without a token the scenario still measures the authenticated endpoints'
// 401 boundary; with K6_AUTH_TOKEN it measures the real read paths.
const expected = http.expectedStatuses(authToken ? 200 : 401);
const expectedDetail = http.expectedStatuses(authToken ? 200 : 401, 404);

export const options = {
  scenarios: {
    posts_reads: {
      duration,
      executor: "constant-vus",
      gracefulStop: "5s",
      vus: Number.isFinite(vus) && vus > 0 ? vus : 5,
    },
  },
  thresholds: {
    checks: ["rate>0.99"],
    meltiply_check_failures: ["rate<0.01"],
    "http_req_duration{name:posts_list}": ["p(95)<1000", "p(99)<2500"],
    "http_req_duration{name:posts_list_page2}": ["p(95)<1500", "p(99)<3000"],
    "http_req_duration{name:posts_detail}": ["p(95)<1000", "p(99)<2500"],
    meltiply_posts_list_duration: ["p(95)<1000"],
    meltiply_posts_detail_duration: ["p(95)<1000"],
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

export default function postsLocalScenario() {
  let firstPostId = null;

  group("posts list hydration", () => {
    const list = http.get(
      `${baseUrl}/api/v1/posts?limit=60&offset=0`,
      tagged("posts_list", { responseCallback: expected, timeout: "5s" }),
    );
    postsListDuration.add(list.timings.duration);
    const listOk = check(list, {
      "posts list responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
      "posts list has posts array": (response) => {
        if (response.status !== 200) return response.status === 401;
        try {
          const body = JSON.parse(response.body);
          firstPostId = body.posts?.[0]?.id ?? null;
          return Array.isArray(body.posts);
        } catch {
          return false;
        }
      },
    });
    checkFailures.add(!listOk);

    const page2 = http.get(
      `${baseUrl}/api/v1/posts?limit=60&offset=60`,
      tagged("posts_list_page2", { responseCallback: expected, timeout: "5s" }),
    );
    const page2Ok = check(page2, {
      "posts page 2 responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!page2Ok);
  });

  if (firstPostId) {
    group("post detail hydration", () => {
      const detail = http.get(
        `${baseUrl}/api/v1/posts/${firstPostId}`,
        tagged("posts_detail", { responseCallback: expectedDetail, timeout: "5s" }),
      );
      postsDetailDuration.add(detail.timings.duration);
      const detailOk = check(detail, {
        "post detail responded": (response) => response.status === 200,
      });
      checkFailures.add(!detailOk);
    });
  }

  sleep(0.25);
}

export function handleSummary(data) {
  const pick = (name) => data.metrics[`http_req_duration{name:${name}}`]?.values ?? {};
  const summary = {
    checks_failed: data.metrics.checks?.values.fails ?? 0,
    checks_rate: data.metrics.checks?.values.rate ?? null,
    http_req_failed_rate: data.metrics.http_req_failed?.values.rate ?? null,
    http_reqs: data.metrics.http_reqs?.values.count ?? 0,
    iterations: data.metrics.iterations?.values.count ?? 0,
    posts_detail_p95: pick("posts_detail")["p(95)"] ?? null,
    posts_list_p95: pick("posts_list")["p(95)"] ?? null,
    posts_list_page2_p95: pick("posts_list_page2")["p(95)"] ?? null,
    scenario: "posts",
  };
  return {
    stdout: `${JSON.stringify({ meltiply_k6_summary: summary }, null, 2)}\n`,
  };
}
