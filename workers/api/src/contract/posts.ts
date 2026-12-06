import { isUuid } from "@meltiply/domain";
import { parseProviderWireOptions } from "@meltiply/providers";
import { z } from "zod";

import {
  bodyUuid,
  brandProfileIdQuery,
  closedObject,
  rangeChecks,
  rejectWhen,
  limitQuery,
  nullableText,
  offsetQuery,
  postText,
  postTitle,
  preflight,
  queryUuid,
  rfc3339,
  stringList,
  uuidList,
} from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { Post, PostListResponse, PostStatus } from "./post-schemas";
import { PostProviderOptions, providerOptionSchemas } from "./provider-options";

const plainRecord = z.record(z.string(), z.unknown());

const providerOptions = preflight(
  (value, report) => {
    const parsed = value === null ? undefined : parseProviderWireOptions(value);
    if (parsed && !parsed.ok) report(parsed.message);
  },
  z.lazy(() => PostProviderOptions).nullable(),
);

const PostTargetInput = closedObject(
  z
    .strictObject({
      signature: z
        .string({ error: "signature must be a string or null." })
        .refine((value) => value.length <= 1_000, "signature is too long.")
        .meta({ maxLength: 1_000 })
        .nullable()
        .optional(),
      attachment_ids: uuidList("attachment_ids").nullable().optional(),
      description_override: nullableText("description_override").optional(),
      hashtags: stringList("hashtags").optional(),
      platform_account_id: bodyUuid("platform_account_id"),
      provider_options: providerOptions.optional(),
      title_override: nullableText("title_override").optional(),
    })
    .check(
      rejectWhen((target) => target.provider_options === null, {
        message: "provider_options must be an object.",
        path: "provider_options",
      }),
    ),
  "Each target must be an object.",
).meta({
  id: "PostTargetInput",
  description:
    "Per-Channel settings to persist for one Platform account.\nsignature is the resolved signature snapshot the composer previewed for\nthis target; the server stores it verbatim and later template edits do\nnot change it. attachment_ids: null or omitted inherits the Post's\nordered attachments, [] publishes text only, and a list overrides\nmembership and order for this target. Each account appears at most\nonce.\n",
});

export type PostTargetBody = z.output<typeof PostTargetInput>;

const targets = preflight(
  (value, report) => {
    const list = z.array(z.unknown()).safeParse(value);
    if (list.success && list.data.length > 20) report("targets must contain at most 20 entries.");
  },
  z.array(PostTargetInput, { error: "targets must be an array." }).max(20),
);

const ownerRule =
  "The Post's owning Brand Profile; required as mutation scope\nproof and must equal the stored value.\n";

const withoutNullAttachments = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess((value) => {
    const record = plainRecord.safeParse(value);
    if (!record.success || record.data.attachment_ids !== null) return value;
    const { attachment_ids: _omitted, ...rest } = record.data;
    return rest;
  }, schema);

const composition = {
  attachment_ids: uuidList("attachment_ids").optional(),
  brand_profile_id: bodyUuid("brand_profile_id"),
  default_text: postText("default_text").optional(),
  targets: targets.optional(),
  title: postTitle("title").optional(),
};

const CreatePostRequest = withoutNullAttachments(
  z.strictObject({
    ...composition,
    brand_profile_id: composition.brand_profile_id.meta({
      description: "Active Brand Profile that will own the Post.",
    }),
  }),
).meta({
  id: "CreatePostRequest",
  description:
    "Creates one authoritative draft containing text, Assets, or provider-hosted\ncontent such as a link, repost, or prepared Live workflow. attachment_ids is the\nordered attachment set; the array order becomes the attachment\npositions and each Asset may appear once. References may name Assets\nstill uploading or processing inside a live upload session of the\nsame Brand Profile; readiness is required only at schedulePost.\n",
  anyOf: [
    {
      required: ["default_text"],
      properties: { default_text: { type: "string", minLength: 1 } },
    },
    {
      required: ["attachment_ids"],
      properties: { attachment_ids: { type: "array", minItems: 1 } },
    },
    {
      required: ["targets"],
      properties: { targets: { type: "array", minItems: 1 } },
      description:
        "The server requires actual Channel text or provider-hosted content, not an empty target scaffold.",
    },
  ],
});

const UpdatePostRequest = withoutNullAttachments(
  z.strictObject({
    ...composition,
    brand_profile_id: composition.brand_profile_id.meta({ description: ownerRule }),
  }),
).meta({
  id: "UpdatePostRequest",
  description:
    "Patch-style save of the same Post. Omitted fields stay unchanged;\nattachment_ids replaces the whole ordered set and targets replaces\nthe saved target set. The request must name the Post's owning Brand\nProfile (mismatch is a 422 validation error) and cannot leave the\nPost without text, attachments, or provider-hosted content; claims to\nAssets already claimed for deletion are rejected.\n",
});

const DeletePostRequest = z
  .strictObject({
    brand_profile_id: bodyUuid("brand_profile_id").meta({
      description: "Selected Brand Profile; must own the addressed Post.",
    }),
  })
  .meta({ id: "DeletePostRequest" });

const SchedulePostRequest = preflight(
  (value, report) => {
    const record = plainRecord.safeParse(value);
    if (record.success && "scheduled_at" in record.data === "queue_id" in record.data) {
      report("Supply exactly one of scheduled_at or queue_id.");
    }
  },
  z.strictObject({
    brand_profile_id: bodyUuid("brand_profile_id").meta({ description: ownerRule }),
    targets: targets.optional(),
    queue_id: bodyUuid("queue_id").optional(),
    scheduled_at: rfc3339("scheduled_at").nullable().optional(),
  }),
).meta({
  id: "SchedulePostRequest",
  description:
    "Schedules or immediately publishes the Post to its target Channels.\nscheduled_at null means publish now; a timestamp schedules every\naffected target. Alternatively queue_id reserves the next free\nstrictly future weekly slot and applies its instant to every pending\ntarget. Existing Queue membership retains its instant on repeat\nenqueue; remove it before manual scheduling or Publish Now. DST gaps\nskip nonexistent slots; overlaps use the later standard-time instant.\nWhen targets is present it replaces the saved target set and defines\nthe pending-Distribution diff; when absent\nthe saved Post targets are used. At least one effective target is\nrequired, and every affected target must pass Platform capability\nand attachment-readiness validation before any Distribution is\naccepted.\n",
  oneOf: [{ required: ["scheduled_at"] }, { required: ["queue_id"] }],
});

export type CreatePostBody = z.output<typeof CreatePostRequest>;
export type SchedulePostBody = z.output<typeof SchedulePostRequest>;

export const postParams = z.object({
  post_id: z
    .string()
    .refine(isUuid, "post_id must be a valid UUID.")
    .meta({ description: "Durable Post identifier within the active workspace.", format: "uuid" }),
});

const postsShape = z.object({
  limit: limitQuery,
  offset: offsetQuery,
  status: PostStatus.optional(),
  brand_profile_id: brandProfileIdQuery,
  queue_id: queryUuid("queue_id").optional(),
  queue_assigned_from: rfc3339("start")
    .meta({
      description:
        "Inclusive Queue assignment instant. Supply with queue_id and\nqueue_assigned_before; the UTC window must not exceed 63 days.\n",
      format: "date-time",
    })
    .optional(),
  queue_assigned_before: rfc3339("end")
    .meta({
      description:
        "Exclusive Queue assignment instant. Supply with queue_id and\nqueue_assigned_from; filters immutable membership times, not\nper-Channel delivery or Post creation times.\n",
      format: "date-time",
    })
    .optional(),
});

type PostsQuery = z.output<typeof postsShape>;

const windowed = (query: PostsQuery) =>
  query.queue_assigned_from !== undefined || query.queue_assigned_before !== undefined;

const postsQuery = postsShape.check(
  rejectWhen<PostsQuery>((query) => windowed(query) && !query.queue_id, {
    message: "Queue assignment windows require queue_id.",
    path: "queue_id",
  }),
  rejectWhen<PostsQuery>(
    (query) => windowed(query) && !!query.queue_id && query.queue_assigned_from === undefined,
    { message: "start must be an RFC3339 timestamp.", path: "queue_assigned_from" },
  ),
  rejectWhen<PostsQuery>(
    (query) =>
      !!query.queue_id &&
      query.queue_assigned_from !== undefined &&
      query.queue_assigned_before === undefined,
    { message: "end must be an RFC3339 timestamp.", path: "queue_assigned_before" },
  ),
  ...rangeChecks<PostsQuery>(
    (query) => ({ end: query.queue_assigned_before, start: query.queue_assigned_from }),
    "queue_assigned_before",
    63,
  ),
);

export const listPosts = defineQuery({
  method: "get",
  path: "/posts",
  operationId: "listPosts",
  summary: "List Posts with ordered attachments and per-Channel outcomes",
  params: noInput,
  query: postsQuery,
  queryComponents: { limit: "Limit", offset: "Offset", brand_profile_id: "BrandProfileId" },
  validationOrder: [
    "status",
    "brand_profile_id",
    "queue_id",
    "queue_assigned_from",
    "queue_assigned_before",
    "limit",
    "offset",
  ],
  blankQuery: ["queue_id", "queue_assigned_from", "queue_assigned_before"],
  status: 200,
  success: { description: "Paginated Posts in stable identity order.", schema: PostListResponse },
  errors: [400, 401],
});

export const createPost = defineMutation({
  method: "post",
  path: "/posts",
  operationId: "createPost",
  summary: "Create a nonempty authoritative draft Post",
  description:
    "Creates one durable Post that owns its default content, ordered\nattachments, and saved per-Channel target settings. A draft needs no\ntarget Channels: the request must carry text or at least one\nattachment so an empty composer never persists an empty Post. Saving\nthe same composition again is an updatePost call on the returned id,\nnot another createPost.\n",
  params: noInput,
  body: CreatePostRequest,
  status: 201,
  success: { description: "Draft Post created.", schema: Post },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [400, 401, 403, 409, 422],
});

export const getPost = defineQuery({
  method: "get",
  path: "/posts/{post_id}",
  operationId: "getPost",
  summary: "Get a Post with ordered attachments, targets, and outcomes",
  params: postParams,
  query: noInput,
  conditional: true,
  status: 200,
  success: { description: "Post.", schema: Post },
  errors: [401, 404],
});

export const updatePost = defineMutation({
  method: "patch",
  path: "/posts/{post_id}",
  operationId: "updatePost",
  summary: "Save the same Post's content, attachments, and target settings",
  description:
    "Authoritatively persists the whole draft surface of one Post —\ndefault text, ordered attachment set, and per-Channel target\nsettings — without requiring any target Channel. Attachments may\nreference Assets that are still uploading or processing; readiness\nis required only by schedulePost. The request must name the Post's\nowning Brand Profile and cannot leave the Post empty (no text and no\nattachments); pending attachments keep their ownership while\nasynchronous processing continues. Already-claimed or published\nDistribution outcomes are never rewritten by a save.\n",
  params: postParams,
  body: UpdatePostRequest,
  status: 200,
  success: { description: "Saved Post.", schema: Post },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [400, 401, 403, 404, 409, 422],
});

export const deletePost = defineMutation({
  method: "delete",
  path: "/posts/{post_id}",
  operationId: "deletePost",
  summary: "Soft-delete a Post and release its attachment references",
  description:
    "Deletes the Post draft surface and stops publishing its pending\nDistributions. Distribution outcomes already delivered to a Provider\nremain immutable publication history — deleting a Post never\nunpublishes live Channel copies — and referenced Assets stay alive\nwhile another retained Post, an in-flight processing job, or an\nunfinished attempt still needs them; otherwise each detached Asset\nstarts its own orphan grace period.\n",
  params: postParams,
  body: DeletePostRequest,
  status: 200,
  success: { description: "Deleted Post snapshot.", schema: Post },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [401, 403, 404, 409, 422],
});

export const schedulePost = defineMutation({
  method: "post",
  path: "/posts/{post_id}/schedule",
  operationId: "schedulePost",
  summary: "Schedule or immediately publish a Post to its target Channels",
  description:
    "Resolves every requested or already-saved target into one pending\nDistribution per Post and Platform account, validating each target\nagainst Platform capabilities and confirmed-ready attachment\nrenditions before accepting it. A null scheduled_at publishes\nimmediately; otherwise the same time applies to every target. The\noperation atomically creates or updates only still-editable pending\nDistributions and never republishes, mutates, or rewrites an\nalready-claimed, published, cancelled, or reconciliation-bound\noutcome; eligible retries go through retryDistribution. Repeating\nthe same scheduling intent cannot create a second Post or duplicate\nDistribution row.\n",
  params: postParams,
  body: SchedulePostRequest,
  status: 200,
  success: { description: "Post with the updated per-Channel pending outcomes.", schema: Post },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [400, 401, 403, 404, 409, 422],
});

export const postRoutes: RouteFamily = {
  tag: "Posts",
  prefix: "/posts",
  pathParameters: { post_id: "PostId" },
  externalSchemas: providerOptionSchemas,
  operations: [listPosts, createPost, getPost, updatePost, deletePost, schedulePost],
};
