import { z } from "zod";

import { brandProfileIdQuery, integerQuery, queryUuid, rangeChecks, rfc3339 } from "./fields";
import { distributionParams } from "./distributions";
import { defineQuery, noInput, type RouteFamily } from "./operation";
import { Platform } from "./platforms";

const AnalyticsRange = z
  .strictObject({
    start: z.string().meta({ format: "date-time" }),
    end: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "AnalyticsRange" });

const MetricTotals = z
  .strictObject({
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    watch_time_sec: z.int().min(0),
    reach: z.int().min(0),
    impressions: z.int().min(0),
    post_count: z.int().min(0),
  })
  .meta({ id: "MetricTotals" });

const PlatformMetrics = z
  .strictObject({
    platform: Platform,
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    watch_time_sec: z.int().min(0),
    reach: z.int().min(0),
    impressions: z.int().min(0),
    post_count: z.int().min(0),
    last_synced_at: z.string().nullable().meta({
      description:
        "Latest snapshot time for this Platform's published Distributions in\nscope, or null when no snapshot has been stored yet. Null\ndistinguishes an unsynced Platform from a measured zero.\n",
      format: "date-time",
    }),
  })
  .meta({ id: "PlatformMetrics" });

const AnalyticsSummary = z
  .strictObject({
    range: AnalyticsRange,
    totals: MetricTotals,
    by_platform: z.array(PlatformMetrics),
    last_synced_at: z.string().nullable().meta({ format: "date-time" }),
    partial: z.boolean(),
    unsupported_platforms: z.array(Platform).meta({ uniqueItems: true }),
  })
  .meta({ id: "AnalyticsSummary" });

const AnalyticsPostRow = z
  .strictObject({
    post_id: z.string().meta({ format: "uuid" }),
    title: z
      .string()
      .meta({ description: "Post title; may be empty when the composition has no title." }),
    excerpt: z.string().meta({
      description:
        "First 140 characters of the Post's default text with whitespace\ncollapsed; may be empty.\n",
    }),
    published_at: z.string().meta({
      description: "Earliest publication time among the included Distributions.",
      format: "date-time",
    }),
    destination_count: z
      .int()
      .min(0)
      .meta({ description: "Number of published Distributions included for this Post." }),
    synced_destination_count: z.int().min(0).meta({
      description:
        "Included Distributions with at least one snapshot at or before the\nrange end. Fewer than `destination_count` means some destinations\ncontribute zero until their first sync.\n",
    }),
    platforms: z.array(Platform).meta({ uniqueItems: true }),
    unsupported_platforms: z.array(Platform).meta({ uniqueItems: true }),
    last_synced_at: z.string().nullable().meta({
      description:
        "Latest snapshot time among the Post's included Distributions, or\nnull when none has been stored yet.\n",
      format: "date-time",
    }),
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
  })
  .meta({ id: "AnalyticsPostRow" });

const AnalyticsPostsResponse = z
  .strictObject({
    posts: z.array(AnalyticsPostRow),
    has_more: z.boolean(),
    limit: z.int().min(1).max(100),
    offset: z.int().min(0),
  })
  .meta({ id: "AnalyticsPostsResponse" });

const AnalyticsAccumulationPoint = z
  .strictObject({
    elapsed_hours: z.int().min(0),
    avg_engagement: z.number().min(0),
    observations: z.int().min(0),
  })
  .meta({ id: "AnalyticsAccumulationPoint" });

const AnalyticsBestTime = z
  .strictObject({
    day_of_week: z.int().min(0).max(6),
    hour: z.int().min(0).max(23),
    posts: z.int().min(0),
    avg_views: z.number().min(0),
    avg_likes: z.number().min(0),
    avg_comments: z.number().min(0),
    avg_shares: z.number().min(0),
    avg_engagement: z.number().min(0),
  })
  .meta({ id: "AnalyticsBestTime" });

const AnalyticsDaySeries = z
  .strictObject({
    date: z.string().meta({ format: "date" }),
    platform: Platform,
    posts: z.int().min(0),
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    impressions: z.int().min(0),
    reach: z.int().min(0),
    last_synced_at: z.string().nullable().meta({ format: "date-time" }),
  })
  .meta({ id: "AnalyticsDaySeries" });

const AnalyticsFollowerPoint = z
  .strictObject({
    captured_at: z.string().meta({ format: "date-time" }),
    followers: z.int().min(0),
  })
  .meta({ id: "AnalyticsFollowerPoint" });

const AnalyticsFollowerSeries = z
  .strictObject({
    platform: Platform,
    account_id: z.string().meta({ format: "uuid" }),
    account_name: z.string().nullable(),
    points: z.array(AnalyticsFollowerPoint),
  })
  .meta({ id: "AnalyticsFollowerSeries" });

export const AnalyticsFormat = z
  .enum(["text", "image", "video", "carousel"], { error: "format is invalid." })
  .meta({ id: "AnalyticsFormat" });

const AnalyticsFormatBreakdown = z
  .strictObject({
    format: AnalyticsFormat,
    posts: z.int().min(0),
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    engagement: z.int().min(0),
    avg_views: z.number().min(0),
    avg_engagement: z.number().min(0),
    last_synced_at: z.string().nullable().meta({ format: "date-time" }),
  })
  .meta({ id: "AnalyticsFormatBreakdown" });

const AnalyticsPlatformBreakdown = z
  .strictObject({
    platform: Platform,
    posts: z.int().min(0),
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    impressions: z.int().min(0),
    reach: z.int().min(0),
    engagement_rate: z.number().min(0).nullable(),
    followers: z.int().min(0).nullable(),
    follower_gain: z.int().nullable(),
    saves: z.int().min(0).nullable(),
    clicks: z.int().min(0).nullable(),
    last_synced_at: z.string().nullable().meta({ format: "date-time" }),
  })
  .meta({ id: "AnalyticsPlatformBreakdown" });

const AnalyticsDashboard = z
  .strictObject({
    range: AnalyticsRange,
    series: z.array(AnalyticsDaySeries),
    best_times: z.array(AnalyticsBestTime),
    formats: z.array(AnalyticsFormatBreakdown),
    platforms: z.array(AnalyticsPlatformBreakdown),
    cohort: AnalyticsSummary,
    followers: z.array(AnalyticsFollowerSeries),
    accumulation: z.array(AnalyticsAccumulationPoint),
    unavailable_metrics: z.array(z.enum(["saves", "clicks", "followers"])),
  })
  .meta({ id: "AnalyticsDashboard" });

const AnalyticsSnapshot = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    distribution_id: z.string().meta({ format: "uuid" }),
    post_id: z.string().meta({
      description:
        "Post that owns the measured Distribution; identical to\ndistributions.post_id for that outcome.\n",
      format: "uuid",
    }),
    views: z.int().min(0),
    likes: z.int().min(0),
    comments: z.int().min(0),
    shares: z.int().min(0),
    watch_time_sec: z.int().min(0),
    reach: z.int().min(0),
    impressions: z.int().min(0),
    snapshot_at: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "AnalyticsSnapshot" });

const AnalyticsSnapshotsResponse = z
  .strictObject({
    snapshots: z.array(AnalyticsSnapshot),
  })
  .meta({ id: "AnalyticsSnapshotsResponse" });

const AnalyticsMetric = z
  .enum(["views", "likes", "comments", "shares"], { error: "metric is invalid." })
  .meta({
    id: "AnalyticsMetric",
    description: "Stored metric that ranks the Post analytics rows.",
  });

const cohortShape = {
  start: rfc3339("start"),
  end: rfc3339("end"),
  platform: Platform.optional(),
  account_id: queryUuid("account_id").optional(),
  format: AnalyticsFormat.optional(),
  brand_profile_id: brandProfileIdQuery,
};

const cohortOrder = ["start", "end", "platform", "brand_profile_id", "account_id", "format"];

const cohortComponents = {
  start: "RequiredStart",
  end: "RequiredEnd",
  brand_profile_id: "BrandProfileId",
};

export type CohortQuery = z.output<z.ZodObject<typeof cohortShape>>;

const cohortQuery = z
  .object(cohortShape)
  .check(...rangeChecks<CohortQuery>((value) => value, "end", 366));

const postsShape = z.object({
  ...cohortShape,
  metric: z
    .lazy(() => AnalyticsMetric)
    .optional()
    .meta({ default: "views" }),
  limit: integerQuery("limit", { maximum: 100, minimum: 1 }, z.int().min(1).max(100).default(10)),
  offset: integerQuery("offset", { maximum: 2_147_483_647, minimum: 0 }, z.int().min(0).default(0)),
});

type PostsQuery = z.output<typeof postsShape>;

const postsQuery = postsShape.check(...rangeChecks<PostsQuery>((value) => value, "end", 366));

const snapshotsShape = z.object({
  start: rfc3339("start").optional(),
  end: rfc3339("end").optional(),
  limit: integerQuery("limit", { maximum: 500, minimum: 1 }, z.int().min(1).max(500).default(100)),
});

type SnapshotsQuery = z.output<typeof snapshotsShape>;

const snapshotsQuery = snapshotsShape.check(
  ...rangeChecks<SnapshotsQuery>((value) => value, "end", 366),
);

export const getAnalyticsSummary = defineQuery({
  method: "get",
  path: "/analytics",
  operationId: "getAnalyticsSummary",
  summary: "Get aggregate analytics for a date range",
  params: noInput,
  query: cohortQuery,
  queryComponents: cohortComponents,
  validationOrder: cohortOrder,
  status: 200,
  success: { description: "Aggregate and per-platform analytics.", schema: AnalyticsSummary },
  errors: [400, 401],
});

export const getAnalyticsPosts = defineQuery({
  method: "get",
  path: "/analytics/posts",
  operationId: "getAnalyticsPosts",
  summary: "List Posts ranked by stored analytics in a published cohort",
  description:
    "Ranks Posts by their selected stored metric for Distributions published\ninside the requested range. Each Distribution contributes its latest\nanalytics snapshot at or before the range end; a Distribution without a\nsnapshot still counts as a destination and contributes zero. Ordering is\nthe selected metric descending, then publication time descending, then\nPost id ascending. Soft-deleted Posts and Brand Profiles are excluded.\n",
  params: noInput,
  query: postsQuery,
  queryComponents: cohortComponents,
  validationOrder: [...cohortOrder, "metric", "limit", "offset"],
  status: 200,
  success: { description: "Ranked Posts and pagination metadata.", schema: AnalyticsPostsResponse },
  errors: [400, 401],
});

export const getAnalyticsDashboard = defineQuery({
  method: "get",
  path: "/analytics/dashboard",
  operationId: "getAnalyticsDashboard",
  summary: "Read the analytics dashboard series and breakdowns",
  description:
    "Returns stored-snapshot aggregates for the published cohort. Daily\nseries carry measured counter changes between consecutive snapshots,\nnot lifetime totals. Follower series come from account snapshots.\nMetrics a Provider does not expose are returned as null or listed in\n`unavailable_metrics`; they are never fabricated as zero. `cohort`\ncarries the same published-cohort summary as `GET /analytics`, so a\nclient can render KPIs, coverage, and the platform comparison from one\nrequest.\n",
  params: noInput,
  query: cohortQuery,
  queryComponents: cohortComponents,
  validationOrder: cohortOrder,
  status: 200,
  success: { description: "Dashboard series and breakdowns.", schema: AnalyticsDashboard },
  errors: [400, 401],
});

export const getDistributionAnalytics = defineQuery({
  method: "get",
  path: "/analytics/{distribution_id}",
  operationId: "getDistributionAnalytics",
  summary: "Get one distribution's analytics snapshots",
  params: distributionParams,
  query: snapshotsQuery,
  queryComponents: { start: "Start", end: "End" },
  validationOrder: ["start", "end", "limit"],
  status: 200,
  success: { description: "Ordered analytics snapshots.", schema: AnalyticsSnapshotsResponse },
  errors: [400, 401, 404],
});

export const analyticsRoutes: RouteFamily = {
  tag: "Analytics",
  prefix: "/analytics",
  pathParameters: { distribution_id: "DistributionId" },
  operations: [
    getAnalyticsSummary,
    getAnalyticsPosts,
    getAnalyticsDashboard,
    getDistributionAnalytics,
  ],
};
