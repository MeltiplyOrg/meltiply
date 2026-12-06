import type { components } from "@meltiply/contracts/schema";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import type { CoreApiService } from "../src/core-types";
import { fakeCoreService } from "../test-support/fakes";
import {
  accountId,
  brandProfileId,
  distributionId,
  envelope,
  recorderOf,
  send,
  unexpected,
} from "../test-support/http";

type Schemas = components["schemas"];

const recording = recorderOf<CoreApiService>();

const totals = {
  comments: 0,
  impressions: 0,
  likes: 0,
  post_count: 0,
  reach: 0,
  shares: 0,
  views: 0,
  watch_time_sec: 0,
};
const range = { end: "2026-01-31T00:00:00.000Z", start: "2026-01-01T00:00:00.000Z" };
const summary: Schemas["AnalyticsSummary"] = {
  by_platform: [],
  last_synced_at: null,
  partial: false,
  range,
  totals,
  unsupported_platforms: [],
};
const dashboard: Schemas["AnalyticsDashboard"] = {
  accumulation: [],
  best_times: [],
  cohort: summary,
  followers: [],
  formats: [],
  platforms: [],
  range,
  series: [],
  unavailable_metrics: [],
};
const ranked: Schemas["AnalyticsPostsResponse"] = {
  has_more: false,
  limit: 10,
  offset: 0,
  posts: [],
};

const window = "start=2026-01-01T00:00:00Z&end=2026-01-31T00:00:00Z";
const start = new Date("2026-01-01T00:00:00Z");
const end = new Date("2026-01-31T00:00:00Z");

const badRange = (message: string) => envelope("invalid_range", message);
const badRequest = (message: string) => envelope("invalid_request", message);

const cohortPaths = ["/api/v1/analytics", "/api/v1/analytics/posts", "/api/v1/analytics/dashboard"];

function cohortService(overrides: Partial<CoreApiService> = {}) {
  return {
    coreService: fakeCoreService({
      analyticsPosts: unexpected,
      dashboardAnalytics: unexpected,
      summaryAnalytics: unexpected,
      ...overrides,
    }),
  };
}

describe("Analytics HTTP contract", () => {
  describe("cohort filters shared by the summary, posts, and dashboard reads", () => {
    it.each(cohortPaths)("%s rejects a missing start or end", async (path) => {
      const noStart = await send({
        dependencies: cohortService(),
        path: `${path}?end=${end.toISOString()}`,
      });
      const noEnd = await send({
        dependencies: cohortService(),
        path: `${path}?start=${start.toISOString()}`,
      });
      const blank = await send({ dependencies: cohortService(), path: `${path}?start=&end=` });
      expect([noStart.status, noStart.text]).toEqual([
        400,
        badRequest("start must be an RFC3339 timestamp."),
      ]);
      expect([noEnd.status, noEnd.text]).toEqual([
        400,
        badRequest("end must be an RFC3339 timestamp."),
      ]);
      expect(blank.text).toBe(badRequest("start must be an RFC3339 timestamp."));
    });

    it.each([
      ["a bare date", "2026-01-01"],
      ["a time without an offset", "2026-01-01T00:00:00"],
      ["an impossible month", "2026-13-01T00:00:00Z"],
    ])("rejects %s", async (_example, value) => {
      const response = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics?start=${value}&end=2026-01-31T00:00:00Z`,
      });
      expect(response.text).toBe(badRequest("start must be an RFC3339 timestamp."));
    });

    it.each([
      [
        "a reversed range",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z",
        "end must be at or after start.",
      ],
      [
        "a range of 367 days",
        "start=2026-01-01T00:00:00Z&end=2027-01-03T00:00:00Z",
        "The requested range cannot exceed 366 days.",
      ],
    ])("answers %s with invalid_range", async (_example, query, message) => {
      for (const path of cohortPaths) {
        const response = await send({ dependencies: cohortService(), path: `${path}?${query}` });
        expect([response.status, response.text]).toEqual([400, badRange(message)]);
      }
    });

    it("accepts a range of exactly 366 days", async () => {
      const summaryAnalytics = recording("summaryAnalytics", () => Effect.succeed(summary));
      const response = await send({
        dependencies: cohortService({ summaryAnalytics }),
        path: "/api/v1/analytics?start=2026-01-01T00:00:00Z&end=2027-01-02T00:00:00Z",
      });
      expect(response.status).toBe(200);
    });

    it.each([
      ["platform", "platform=myspace", "The platform is not supported."],
      ["brand profile", "brand_profile_id=nope", "brand_profile_id must be a valid UUID."],
      ["account", "account_id=nope", "account_id must be a valid UUID."],
      ["format", "format=toString", "format is invalid."],
    ])("rejects an invalid %s", async (_example, filter, message) => {
      for (const path of cohortPaths) {
        const response = await send({
          dependencies: cohortService(),
          path: `${path}?${window}&${filter}`,
        });
        expect([response.status, response.text]).toEqual([400, badRequest(message)]);
      }
    });

    it("reports the first failing filter in the order the legacy handler checked them", async () => {
      const order = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics?${window}&format=bad&account_id=nope&brand_profile_id=nope&platform=bad`,
      });
      const afterPlatform = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics?${window}&format=bad&account_id=nope&brand_profile_id=nope`,
      });
      const afterBrand = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics?${window}&format=bad&account_id=nope`,
      });
      expect([order.text, afterPlatform.text, afterBrand.text]).toEqual([
        badRequest("The platform is not supported."),
        badRequest("brand_profile_id must be a valid UUID."),
        badRequest("account_id must be a valid UUID."),
      ]);
      const rangeFirst = await send({
        dependencies: cohortService(),
        path: "/api/v1/analytics?start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z&platform=bad",
      });
      expect(rangeFirst.text).toBe(badRange("end must be at or after start."));
    });

    it("ignores unknown query parameters and treats empty filters as absent", async () => {
      const summaryAnalytics = recording("summaryAnalytics", () => Effect.succeed(summary));
      const response = await send({
        dependencies: cohortService({ summaryAnalytics }),
        path: `/api/v1/analytics?${window}&platform=&brand_profile_id=&account_id=&format=&extra=1`,
      });
      expect(response.status).toBe(200);
      expect(summaryAnalytics.calls[0]?.[2]).toEqual({ end, start });
    });
  });

  describe("getAnalyticsSummary and getAnalyticsDashboard", () => {
    const filters = `platform=threads&brand_profile_id=${brandProfileId}&account_id=${accountId}&format=video`;
    const forwarded = {
      accountId,
      brandProfileId,
      end,
      format: "video",
      platform: "threads",
      start,
    };

    it("forwards every filter to the summary read", async () => {
      const summaryAnalytics = recording("summaryAnalytics", () => Effect.succeed(summary));
      const response = await send({
        dependencies: cohortService({ summaryAnalytics }),
        path: `/api/v1/analytics?${window}&${filters}`,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual(summary);
      expect(summaryAnalytics.calls[0]?.[2]).toEqual(forwarded);
    });

    it("forwards every filter to the dashboard read", async () => {
      const dashboardAnalytics = recording("dashboardAnalytics", () => Effect.succeed(dashboard));
      const response = await send({
        dependencies: cohortService({ dashboardAnalytics }),
        path: `/api/v1/analytics/dashboard?${window}&${filters}`,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual(dashboard);
      expect(dashboardAnalytics.calls[0]?.[2]).toEqual(forwarded);
    });

    it("passes a storage failure through its error envelope", async () => {
      const response = await send({
        dependencies: cohortService({
          summaryAnalytics: () => Effect.fail(new CoreApiError(404, "not_found", "Not found.")),
        }),
        path: `/api/v1/analytics?${window}`,
      });
      expect([response.status, response.text]).toEqual([404, envelope("not_found", "Not found.")]);
    });
  });

  describe("getAnalyticsPosts", () => {
    it("defaults the metric to views and paginates ten rows from offset zero", async () => {
      const analyticsPosts = recording("analyticsPosts", () => Effect.succeed(ranked));
      const response = await send({
        dependencies: cohortService({ analyticsPosts }),
        path: `/api/v1/analytics/posts?${window}`,
      });
      expect(response.status).toBe(200);
      expect(analyticsPosts.calls[0]?.[2]).toEqual({
        end,
        limit: 10,
        metric: "views",
        offset: 0,
        start,
      });
    });

    it("forwards the metric, pagination, and scope filters", async () => {
      const analyticsPosts = recording("analyticsPosts", () => Effect.succeed(ranked));
      await send({
        dependencies: cohortService({ analyticsPosts }),
        path: `/api/v1/analytics/posts?${window}&metric=shares&limit=100&offset=2147483647&platform=tiktok`,
      });
      expect(analyticsPosts.calls[0]?.[2]).toEqual({
        end,
        limit: 100,
        metric: "shares",
        offset: 2_147_483_647,
        platform: "tiktok",
        start,
      });
    });

    it.each([
      ["an unknown metric", "metric=nope", "metric is invalid."],
      ["an inherited property name as the metric", "metric=constructor", "metric is invalid."],
      ["a capitalised metric", "metric=Views", "metric is invalid."],
      ["a limit of zero", "limit=0", "limit must be between 1 and 100."],
      ["a limit above one hundred", "limit=101", "limit must be between 1 and 100."],
      ["a fractional limit", "limit=1.5", "limit must be an integer."],
      ["a negative offset", "offset=-1", "offset must be an integer."],
      [
        "an offset above the 32-bit maximum",
        "offset=2147483648",
        "offset must be between 0 and 2147483647.",
      ],
    ])("rejects %s", async (_example, filter, message) => {
      const response = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics/posts?${window}&${filter}`,
      });
      expect([response.status, response.text]).toEqual([400, badRequest(message)]);
    });

    it("validates the cohort filters before the metric and pagination", async () => {
      const response = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics/posts?${window}&metric=bad&limit=0&format=bad`,
      });
      expect(response.text).toBe(badRequest("format is invalid."));
      const metricFirst = await send({
        dependencies: cohortService(),
        path: `/api/v1/analytics/posts?${window}&metric=bad&limit=0&offset=x`,
      });
      expect(metricFirst.text).toBe(badRequest("metric is invalid."));
    });
  });

  describe("getDistributionAnalytics", () => {
    const path = `/api/v1/analytics/${distributionId}`;
    const snapshots = { snapshots: [] };

    function snapshotService(distributionAnalytics: CoreApiService["distributionAnalytics"]) {
      return { coreService: fakeCoreService({ distributionAnalytics }) };
    }

    it("returns the snapshots with default pagination and no range", async () => {
      const distributionAnalytics = recording("distributionAnalytics", () => Effect.succeed([]));
      const response = await send({ dependencies: snapshotService(distributionAnalytics), path });
      expect([response.status, JSON.parse(response.text)]).toEqual([200, snapshots]);
      expect(distributionAnalytics.calls[0]?.slice(2)).toEqual([
        distributionId,
        { end: undefined, limit: 100, start: undefined },
      ]);
    });

    it("forwards an explicit window and limit", async () => {
      const distributionAnalytics = recording("distributionAnalytics", () => Effect.succeed([]));
      await send({
        dependencies: snapshotService(distributionAnalytics),
        path: `${path}?${window}&limit=500`,
      });
      expect(distributionAnalytics.calls[0]?.[3]).toEqual({ end, limit: 500, start });
    });

    it.each([
      ["a malformed id", "/api/v1/analytics/nope", "distribution_id must be a valid UUID."],
      ["a bad start", `${path}?start=nope`, "start must be an RFC3339 timestamp."],
      ["a bad end", `${path}?end=2026-01-01`, "end must be an RFC3339 timestamp."],
      ["a limit of zero", `${path}?limit=0`, "limit must be between 1 and 500."],
      ["a limit above 500", `${path}?limit=501`, "limit must be between 1 and 500."],
    ])("rejects %s", async (_example, target, message) => {
      const response = await send({ dependencies: snapshotService(unexpected), path: target });
      expect([response.status, response.text]).toEqual([400, badRequest(message)]);
    });

    it.each([
      [
        "a reversed range",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z",
        "end must be at or after start.",
      ],
      [
        "a range above 366 days",
        "start=2025-01-01T00:00:00Z&end=2026-02-01T00:00:00Z",
        "The requested range cannot exceed 366 days.",
      ],
    ])("answers %s with invalid_range", async (_example, query, message) => {
      const response = await send({
        dependencies: snapshotService(unexpected),
        path: `${path}?${query}`,
      });
      expect(response.text).toBe(badRange(message));
    });

    it("checks a half-open window without a range error", async () => {
      const distributionAnalytics = recording("distributionAnalytics", () => Effect.succeed([]));
      const response = await send({
        dependencies: snapshotService(distributionAnalytics),
        path: `${path}?start=2030-01-01T00:00:00Z`,
      });
      expect(response.status).toBe(200);
    });

    it("keeps /analytics/posts and /analytics/dashboard distinct from a distribution id", async () => {
      const posts = await send({ dependencies: cohortService(), path: "/api/v1/analytics/posts" });
      expect(posts.text).toBe(badRequest("start must be an RFC3339 timestamp."));
    });

    it("answers a missing distribution with the service's 404", async () => {
      const response = await send({
        dependencies: snapshotService(() =>
          Effect.fail(new CoreApiError(404, "not_found", "The distribution was not found.")),
        ),
        path,
      });
      expect([response.status, response.text]).toEqual([
        404,
        envelope("not_found", "The distribution was not found."),
      ]);
    });
  });
});
