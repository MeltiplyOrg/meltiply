import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { FailureSummary } from "./assets";
import {
  bodyUuid,
  booleanQuery,
  brandProfileIdQuery,
  limitQuery,
  offsetQuery,
  queryUuid,
} from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { Platform } from "./platforms";

export const ReplyStatus = z
  .enum(["not_replied", "queued", "processing", "replied", "failed", "needs_reconciliation"], {
    error: "reply_status is invalid.",
  })
  .meta({ id: "ReplyStatus" });

const InboxComment = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    distribution_id: z.string().meta({ format: "uuid" }),
    post_id: z.string().meta({
      description:
        "Post that owns the Comment's Distribution; identical to\ndistributions.post_id for that outcome.\n",
      format: "uuid",
    }),
    brand_profile_id: z.string().meta({
      description:
        "Brand Profile that owns the Comment through its Distribution;\nreplies must be sent under this profile.\n",
      format: "uuid",
    }),
    platform: Platform,
    platform_comment_id: z.string(),
    author_name: z.string().nullable(),
    author_avatar: z.string().nullable().meta({ format: "uri" }),
    body: z.string(),
    reply_text: z.string().nullable(),
    reply_status: ReplyStatus,
    failure: z.lazy(() => FailureSummary).nullable(),
    commented_at: z.string().meta({ format: "date-time" }),
    synced_at: z.string().meta({ format: "date-time" }),
    updated_at: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "InboxComment" });

const InboxResponse = z
  .strictObject({
    comments: z.array(InboxComment),
    has_more: z.boolean(),
    limit: z.int().min(1),
    offset: z.int().min(0),
  })
  .meta({ id: "InboxResponse" });

const replyRule = "Reply text must contain between 1 and 5,000 characters.";

const ReplyToCommentRequest = z
  .strictObject({
    brand_profile_id: bodyUuid("brand_profile_id").meta({
      description:
        "Active Brand Profile the reply is sent under; must equal the Brand\nProfile that owns the Comment's Distribution.\n",
    }),
    text: z
      .string({ error: replyRule })
      .trim()
      .refine((value) => value.length >= 1 && value.length <= 5_000, replyRule)
      .meta({ minLength: 1, maxLength: 5_000 }),
  })
  .meta({ id: "ReplyToCommentRequest" });

const commentParams = z.object({
  comment_id: z
    .string()
    .refine(isUuid, "comment_id must be a valid UUID.")
    .meta({ format: "uuid" }),
});

export const listInboxComments = defineQuery({
  method: "get",
  path: "/inbox",
  operationId: "listInboxComments",
  summary: "List synchronized comments",
  params: noInput,
  query: z.object({
    limit: limitQuery,
    offset: offsetQuery,
    unreplied: booleanQuery("unreplied"),
    platform: Platform.optional(),
    distribution_id: queryUuid("distribution_id").optional(),
    reply_status: ReplyStatus.optional(),
    brand_profile_id: brandProfileIdQuery,
  }),
  queryComponents: { limit: "Limit", offset: "Offset", brand_profile_id: "BrandProfileId" },
  validationOrder: [
    "reply_status",
    "distribution_id",
    "brand_profile_id",
    "platform",
    "limit",
    "offset",
    "unreplied",
  ],
  status: 200,
  success: { description: "Paginated comments.", schema: InboxResponse },
  errors: [400, 401],
});

export const replyToComment = defineMutation({
  method: "post",
  path: "/inbox/{comment_id}/reply",
  operationId: "replyToComment",
  summary: "Durably queue a provider comment reply",
  params: commentParams,
  body: ReplyToCommentRequest,
  status: 202,
  success: { description: "Reply durably queued.", schema: InboxComment },
  errors: [400, 401, 403, 404, 409, 422],
});

export const inboxRoutes: RouteFamily = {
  tag: "Inbox",
  prefix: "/inbox",
  pathParameters: { comment_id: "CommentId" },
  operations: [listInboxComments, replyToComment],
};
