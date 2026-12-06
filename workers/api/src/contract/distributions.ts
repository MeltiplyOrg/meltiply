import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { AssetType, FailureSummary } from "./assets";
import {
  brandProfileIdQuery,
  integerQuery,
  limitQuery,
  nullableText,
  offsetQuery,
  queryUuid,
  rangeChecks,
  rfc3339,
  stringList,
} from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { Platform } from "./platforms";
import { ProviderPublishOptions, providerOptionSchemas } from "./provider-options";

const DistributionStatus = z
  .enum(
    [
      "scheduled",
      "queued",
      "processing",
      "awaiting_provider",
      "delivered",
      "published",
      "failed",
      "cancel_requested",
      "cancelled",
      "needs_reconciliation",
    ],
    { error: "status is invalid." },
  )
  .meta({ id: "DistributionStatus" });

const DistributionPublicationMedia = z
  .strictObject({
    asset_id: z.string().meta({
      description:
        "Asset the attempt attached in this position; the identity stays\nstable after the Post detaches it, so published media remains\naddressable through the scoped Asset endpoints while it exists.\n",
      format: "uuid",
    }),
    position: z
      .int()
      .min(0)
      .meta({ description: "Attachment position the publication delivered." }),
    asset_type: AssetType,
    content_type: z.string().nullable().meta({
      description:
        "MIME type of the rendition handed to the Provider, or the\nattachment's declared type when no object could be frozen.\n",
    }),
    file_size: z.int().min(0).nullable(),
    width: z.int().min(0).nullable(),
    height: z.int().min(0).nullable(),
    duration_sec: z.number().min(0).nullable(),
  })
  .meta({ id: "DistributionPublicationMedia" });

const DistributionPublication = z
  .strictObject({
    title: z
      .string()
      .meta({ description: "Frozen caption title; empty when the attempt had none." }),
    text: z
      .string()
      .meta({ description: "Frozen caption body; empty for media-only publications." }),
    signature: z
      .string()
      .max(1000)
      .nullable()
      .meta({ description: "Frozen signature appended to the caption, or null." }),
    hashtags: z.array(z.string().regex(/^[^#\s]+$/)).meta({ uniqueItems: true }),
    provider_options: z
      .lazy(() => ProviderPublishOptions)
      .nullable()
      .meta({ description: "Frozen per-Provider settings the attempt was claimed with." }),
    media: z
      .array(DistributionPublicationMedia)
      .meta({ description: "Frozen media identities in delivered order." }),
  })
  .meta({
    id: "DistributionPublication",
    description:
      "Immutable resolved composition one Provider publish attempt froze at\nclaim time. title, text, and signature are the caption the Channel was\nasked to publish after applying its overrides; media is the exact\nordered set of media identities delivered, each carrying only\ndescriptive facts — never storage keys or signed capabilities. An\nattachment whose rendition was not ready at claim keeps its position\nwith null media facts instead of silently dropping out of the\npublished order.\n",
  });

export const Distribution = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    org_id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({
      description:
        "Brand Profile that owns this Distribution; identical to the owning\nBrand Profile of its Post and Platform account.\n",
      format: "uuid",
    }),
    post_id: z.string().meta({
      description:
        "Post this Distribution publishes to its Platform account. One\nPost/account pair carries one live or historical Distribution\nrow; attempts and retries reuse it.\n",
      format: "uuid",
    }),
    platform_account_id: z.string().nullable().meta({ format: "uuid" }),
    platform: Platform,
    status: DistributionStatus,
    scheduled_at: z.string().nullable().meta({ format: "date-time" }),
    published_at: z.string().nullable().meta({ format: "date-time" }),
    platform_post_id: z.string().nullable(),
    platform_url: z.string().nullable().meta({ format: "uri" }),
    title_override: z.string().max(200).nullable(),
    description_override: z.string().max(5000).nullable(),
    hashtags: z.array(z.string().regex(/^[^#\s]+$/)).meta({ uniqueItems: true }),
    attempt_count: z.int().min(0),
    last_attempt_at: z.string().nullable().meta({ format: "date-time" }),
    next_attempt_at: z.string().nullable().meta({ format: "date-time" }),
    failure: z.lazy(() => FailureSummary).nullable(),
    publication: z
      .lazy(() => DistributionPublication)
      .nullable()
      .meta({
        description:
          "Frozen composition of the newest claimed publish attempt, or null\nwhile no Provider attempt has claimed this Distribution. Once an\nattempt claims work this is the immutable content it published —\nresolved caption, settings, and ordered media identities — so later\nPost or target edits never rewrite what a Channel shows as its\npublished content. Channels without a claim read their pending\ncontent from the Post and target instead.\n",
      }),
    created_at: z.string().meta({ format: "date-time" }),
    updated_at: z.string().meta({ format: "date-time" }),
    provider_warnings: z
      .array(z.enum(["instagram_crossshare_failed", "instagram_publish_partial"]))
      .max(1)
      .meta({
        description:
          "The primary Post published, but a secondary share or some requested Instagram content failed. Do not retry the primary publication.",
        uniqueItems: true,
      })
      .optional(),
    provider_reference: z
      .string()
      .meta({
        description:
          "Opaque remote reference for a terminal native draft, inbox, or\nexperiment handoff. Present only for delivered outcomes; never a\npublic Post ID or an encoder/upload credential.\n",
      })
      .optional(),
  })
  .meta({ id: "Distribution" });

const DistributionListResponse = z
  .strictObject({
    distributions: z.array(Distribution),
    has_more: z.boolean(),
    limit: z.int().min(1),
    offset: z.int().min(0),
  })
  .meta({ id: "DistributionListResponse" });

const CalendarEvent = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    post_id: z.string().meta({
      description:
        "Post this Distribution publishes; the event belongs to that\nPost's calendar grouping rather than any single attachment.\n",
      format: "uuid",
    }),
    brand_profile_id: z.string().meta({
      description: "Brand Profile that owns the underlying Distribution.",
      format: "uuid",
    }),
    post_title: z.string(),
    platform: Platform,
    platform_account_id: z.string().nullable().meta({ format: "uuid" }),
    status: DistributionStatus,
    scheduled_at: z.string().nullable().meta({ format: "date-time" }),
    published_at: z.string().nullable().meta({ format: "date-time" }),
    updated_at: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "CalendarEvent" });

const CalendarResponse = z
  .strictObject({
    events: z.array(CalendarEvent),
  })
  .meta({ id: "CalendarResponse" });

const BroadcastDetails = z.strictObject({
  state: z.enum(["ready", "testing", "live", "ended"]),
  ingestUrl: z.string().optional(),
  streamKey: z.string().optional(),
  providerUrl: z.string().optional(),
  providerPostId: z.string().optional(),
});

const BroadcastEnded = z.strictObject({ ended: z.literal(true).meta({ const: true }) });

const UpdateDistributionRequest = z
  .strictObject({
    scheduled_at: rfc3339("scheduled_at").optional(),
    title_override: nullableText("title_override").optional(),
    description_override: nullableText("description_override").optional(),
    hashtags: stringList("hashtags").optional(),
  })
  .meta({ id: "UpdateDistributionRequest" });

export type UpdateDistributionInput = z.output<typeof UpdateDistributionRequest>;

export const distributionParams = z.object({
  distribution_id: z
    .string()
    .refine(isUuid, "distribution_id must be a valid UUID.")
    .meta({ format: "uuid" }),
});

const distributionsShape = z.object({
  limit: limitQuery,
  offset: offsetQuery,
  status: DistributionStatus.optional(),
  platform: Platform.optional(),
  post_id: queryUuid("post_id").optional(),
  brand_profile_id: brandProfileIdQuery,
  start: rfc3339("start").optional(),
  end: rfc3339("end").optional(),
});

type DistributionsQuery = z.output<typeof distributionsShape>;

const distributionsQuery = distributionsShape.check(
  ...rangeChecks<DistributionsQuery>((value) => value, "end"),
);

const calendarShape = z.object({
  start: rfc3339("start"),
  end: rfc3339("end"),
  limit: integerQuery(
    "limit",
    { maximum: 1_000, minimum: 1 },
    z.int().min(1).max(1_000).default(500),
  ),
  brand_profile_id: brandProfileIdQuery,
});

type CalendarQuery = z.output<typeof calendarShape>;

const calendarQuery = calendarShape.check(
  ...rangeChecks<CalendarQuery>((value) => value, "end", 63),
);

export const listDistributions = defineQuery({
  method: "get",
  path: "/distributions",
  operationId: "listDistributions",
  summary: "List per-Channel distribution outcomes for Posts",
  description:
    "Distributions are the per-Channel publication outcomes of a Post.\nThey are created and edited only through schedulePost; this read\nsurface remains for independent outcome inspection.\n",
  params: noInput,
  query: distributionsQuery,
  queryComponents: {
    limit: "Limit",
    offset: "Offset",
    brand_profile_id: "BrandProfileId",
    start: "Start",
    end: "End",
  },
  validationOrder: [
    "start",
    "end",
    "status",
    "post_id",
    "brand_profile_id",
    "limit",
    "offset",
    "platform",
  ],
  status: 200,
  success: { description: "Paginated distributions.", schema: DistributionListResponse },
  errors: [400, 401],
});

export const getDistribution = defineQuery({
  method: "get",
  path: "/distributions/{distribution_id}",
  operationId: "getDistribution",
  summary: "Get a distribution",
  params: distributionParams,
  query: noInput,
  conditional: true,
  status: 200,
  success: { description: "Distribution.", schema: Distribution },
  errors: [401, 404],
});

export const updateScheduledDistribution = defineMutation({
  method: "patch",
  path: "/distributions/{distribution_id}",
  operationId: "updateScheduledDistribution",
  summary: "Update a distribution while it is still scheduled",
  params: distributionParams,
  body: UpdateDistributionRequest,
  status: 200,
  success: { description: "Updated scheduled distribution.", schema: Distribution },
  errors: [400, 401, 404, 409, 422],
});

export const cancelDistribution = defineMutation({
  method: "delete",
  path: "/distributions/{distribution_id}",
  operationId: "cancelDistribution",
  summary: "Cancel or request cancellation",
  params: distributionParams,
  body: noInput,
  status: 202,
  success: { description: "Cancellation requested for in-flight work.", schema: Distribution },
  alsoNoContent: { description: "Scheduled/queued distribution cancelled." },
  errors: [401, 404, 409],
});

export const getBroadcast = defineQuery({
  method: "get",
  path: "/distributions/{distribution_id}/broadcast",
  operationId: "getBroadcast",
  summary: "Read encoder credentials and live state",
  description: "Admin and Editor only. Contains secrets; responses are never cached.",
  params: distributionParams,
  query: noInput,
  noStore: true,
  status: 200,
  success: {
    description: "Current provider broadcast state and owner-scoped RTMPS credentials.",
    schema: BroadcastDetails,
  },
  responseHeaders: { "Cache-Control": { type: "string", const: "no-store" } },
  errors: [400, 401, 403, 404, 409, 422, 429, 502, 503],
});

export const endBroadcast = defineMutation({
  method: "post",
  path: "/distributions/{distribution_id}/broadcast/end",
  operationId: "endBroadcast",
  summary: "End the existing live broadcast",
  description:
    "Writer-only remote write. A durable per-Distribution reservation fences\nconcurrent clients even when they choose different Idempotency-Key values.\nConfirmed results replay after ending; uncertain results stay fenced for inspection.\n",
  params: distributionParams,
  body: noInput,
  noStore: true,
  status: 200,
  success: { description: "Provider confirmed the broadcast ended.", schema: BroadcastEnded },
  errors: [400, 401, 403, 404, 409, 422, 429, 502, 503],
});

export const retryDistribution = defineMutation({
  method: "post",
  path: "/distributions/{distribution_id}/retry",
  operationId: "retryDistribution",
  summary: "Retry a safely retryable failed distribution",
  params: distributionParams,
  body: noInput,
  status: 202,
  success: { description: "Retry durably queued.", schema: Distribution },
  errors: [401, 404, 409],
});

export const listCalendarEvents = defineQuery({
  method: "get",
  path: "/calendar",
  operationId: "listCalendarEvents",
  summary: "List distribution events in a bounded range",
  params: noInput,
  query: calendarQuery,
  queryComponents: {
    start: "RequiredStart",
    end: "RequiredEnd",
    brand_profile_id: "BrandProfileId",
  },
  status: 200,
  success: { description: "Ordered calendar events.", schema: CalendarResponse },
  errors: [400, 401],
});

export const distributionRoutes: RouteFamily = {
  tag: "Distributions",
  prefix: "/distributions",
  pathParameters: { distribution_id: "DistributionId" },
  externalSchemas: providerOptionSchemas,
  operations: [
    listDistributions,
    getDistribution,
    updateScheduledDistribution,
    cancelDistribution,
    getBroadcast,
    endBroadcast,
    retryDistribution,
  ],
};

export const calendarRoutes: RouteFamily = {
  tag: "Calendar",
  prefix: "/calendar",
  pathParameters: {},
  operations: [listCalendarEvents],
};
