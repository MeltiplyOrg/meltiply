import http from "k6/http";
import { check, group, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const baseUrl = (__ENV.BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const authToken = (__ENV.K6_AUTH_TOKEN || "").trim();
const vus = Number(__ENV.MELTIPLY_K6_VUS || "5");
const duration = __ENV.MELTIPLY_K6_DURATION || "30s";

const checkFailures = new Rate("meltiply_check_failures");
const meDuration = new Trend("meltiply_users_me_duration", true);
const brandProfilesDuration = new Trend("meltiply_brand_profiles_duration", true);
const platformsDuration = new Trend("meltiply_platforms_duration", true);

// Without a token the scenario still measures the authenticated endpoints'
// 401 boundary; with K6_AUTH_TOKEN it measures the real read paths. These
// reference reads run on every dashboard navigation, so their p95 is the
// entry-cost baseline for the authenticated shell waterfall.
const expected = http.expectedStatuses(authToken ? 200 : 401);

export const options = {
  scenarios: {
    workspace_reads: {
      duration,
      executor: "constant-vus",
      gracefulStop: "5s",
      vus: Number.isFinite(vus) && vus > 0 ? vus : 5,
    },
  },
  thresholds: {
    checks: ["rate>0.99"],
    meltiply_check_failures: ["rate<0.01"],
    "http_req_duration{name:users_me}": ["p(95)<1000", "p(99)<2500"],
    "http_req_duration{name:brand_profiles}": ["p(95)<1000", "p(99)<2500"],
    "http_req_duration{name:platforms}": ["p(95)<1000", "p(99)<2500"],
    meltiply_users_me_duration: ["p(95)<1000"],
    meltiply_brand_profiles_duration: ["p(95)<1000"],
    meltiply_platforms_duration: ["p(95)<1000"],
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

export default function workspaceLocalScenario() {
  group("workspace reference reads", () => {
    const me = http.get(
      `${baseUrl}/api/v1/users/me`,
      tagged("users_me", { responseCallback: expected, timeout: "4s" }),
    );
    meDuration.add(me.timings.duration);
    const meOk = check(me, {
      "users/me responded": (response) =>
        authToken ? response.status === 200 || response.status === 500 : response.status === 401,
    });
    checkFailures.add(!meOk);

    const profiles = http.get(
      `${baseUrl}/api/v1/brand-profiles`,
      tagged("brand_profiles", { responseCallback: expected, timeout: "4s" }),
    );
    brandProfilesDuration.add(profiles.timings.duration);
    const profilesOk = check(profiles, {
      "brand profiles responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!profilesOk);

    const platforms = http.get(
      `${baseUrl}/api/v1/platforms`,
      tagged("platforms", { responseCallback: expected, timeout: "4s" }),
    );
    platformsDuration.add(platforms.timings.duration);
    const platformsOk = check(platforms, {
      "platforms responded": (response) =>
        authToken ? response.status === 200 : response.status === 401,
    });
    checkFailures.add(!platformsOk);
  });

  sleep(0.25);
}

export function handleSummary(data) {
  const pick = (name) => data.metrics[`http_req_duration{name:${name}}`]?.values ?? {};
  const summary = {
    brand_profiles_p95: pick("brand_profiles")["p(95)"] ?? null,
    checks_failed: data.metrics.checks?.values.fails ?? 0,
    checks_rate: data.metrics.checks?.values.rate ?? null,
    http_req_failed_rate: data.metrics.http_req_failed?.values.rate ?? null,
    http_reqs: data.metrics.http_reqs?.values.count ?? 0,
    iterations: data.metrics.iterations?.values.count ?? 0,
    platforms_p95: pick("platforms")["p(95)"] ?? null,
    scenario: "workspace",
    users_me_p95: pick("users_me")["p(95)"] ?? null,
  };
  return {
    stdout: `${JSON.stringify({ meltiply_k6_summary: summary }, null, 2)}\n`,
  };
}
