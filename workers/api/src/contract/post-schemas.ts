import { z } from "zod";

import { Asset } from "./assets";
import { Distribution } from "./distributions";
import { Platform } from "./platforms";
import { PostProviderOptions } from "./provider-options";

export const PostStatus = z
  .enum(["draft", "active"], { error: "status is invalid." })
  .meta({ id: "PostStatus" });

const QueueMembership = z
  .strictObject({
    queue_id: z.string().meta({ format: "uuid" }),
    queue_name: z.string(),
    assigned_at: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "QueueMembership" });

const PostAnalytics = z
  .strictObject({
    likes: z.int().min(0).nullable(),
    comments: z.int().min(0).nullable(),
    shares: z.int().min(0).nullable(),
    saves: z.int().min(0).nullable(),
    clicks: z.int().min(0).nullable(),
    views: z.int().min(0).nullable(),
    impressions: z.int().min(0).nullable(),
    reach: z.int().min(0).nullable(),
  })
  .meta({
    id: "PostAnalytics",
    description:
      "Latest measured counters summed across a Post's published Channels.\nChannels without snapshots do not contribute; these are not\ndeduplicated cross-platform audience counts. Saves and clicks are\ncurrently untracked and returned as null.\n",
  });

const PostDistributionAnalytics = z
  .strictObject({
    distribution_id: z.string().meta({ format: "uuid" }),
    platform: Platform,
    analytics: PostAnalytics,
  })
  .meta({ id: "PostDistributionAnalytics" });

const PostAttachment = z
  .strictObject({
    asset_id: z.string().meta({ format: "uuid" }),
    position: z.int().min(0),
    asset: Asset,
  })
  .meta({
    id: "PostAttachment",
    description:
      "One ordered media attachment owned by a Post. position is the\nzero-based creator ordering; the embedded asset carries the current\nupload/processing state so drafts may persist while media is still\npreparing. An Asset may appear in several retained Posts of the same\nBrand Profile without becoming a shared library entry.\n",
  });

const PostTarget = z
  .strictObject({
    platform_account_id: z.string().meta({ format: "uuid" }),
    title_override: z.string().max(200).nullable(),
    description_override: z.string().max(5000).nullable(),
    hashtags: z
      .array(z.string().regex(/^[^#\s]+$/))
      .max(30)
      .meta({ uniqueItems: true }),
    provider_options: z.lazy(() => PostProviderOptions).nullable(),
    signature: z.string().max(1000).nullable(),
    attachment_ids: z
      .array(z.string().meta({ format: "uuid" }))
      .nullable()
      .meta({ uniqueItems: true }),
  })
  .meta({
    id: "PostTarget",
    description:
      "Saved per-Channel settings for one Platform account on this Post.\nsignature is the resolved default signature snapshot this target will\nappend; null means no signature. attachment_ids selects and orders this\nChannel's attachment subset: null inherits the Post's ordered\nattachments, [] publishes text only, and a list overrides both\nmembership and order. Targets may exist before any Distribution;\nreadiness is enforced only when the target is scheduled.\n",
  });

export const Post = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    org_id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({
      description:
        "Brand Profile that owns this Post; identical to the owning Brand\nProfile of every attachment Asset, target account, and\nDistribution of this Post.\n",
      format: "uuid",
    }),
    title: z
      .string()
      .max(200)
      .meta({ description: "Optional label; defaults to an empty string." }),
    default_text: z.string().max(10000).meta({
      description:
        "Post-level caption/body. Empty string with attachments is a\nmedia-only Post; a Post with neither text nor attachments is not\npersistable.\n",
    }),
    status: PostStatus,
    revision: z.int().min(0).meta({
      description:
        "Monotone save counter recorded into each Provider attempt\nsnapshot so later edits cannot mutate claimed or published work.\n",
    }),
    attachments: z.array(PostAttachment).meta({ uniqueItems: true }),
    targets: z.array(PostTarget).max(20),
    distributions: z.array(Distribution),
    analytics: z
      .lazy(() => PostAnalytics)
      .nullable()
      .meta({
        description:
          "Sum of each published Distribution's latest analytics snapshot,\nread in the same scoped Post batch. Null when no published Channel\nhas measurements. Missing measurements do not become zero; an\nexplicitly measured zero remains zero. Unsupported metrics are null.\n",
      }),
    distribution_analytics: z.array(PostDistributionAnalytics).meta({
      description:
        "Latest measured snapshot for each published Distribution, ordered\nby Platform then Distribution id. Empty when no published Channel\nhas a stored snapshot. A Distribution with no snapshot is omitted,\nso the inspector can distinguish awaiting sync from a measured\nzero; this is the per-Channel source of `analytics`.\n",
    }),
    queue_membership: z.lazy(() => QueueMembership).nullable(),
    created_at: z.string().meta({ format: "date-time" }),
    updated_at: z.string().meta({ format: "date-time" }),
  })
  .meta({
    id: "Post",
    description:
      "Durable composition and publication intent. One Post owns its\ndefault content, ordered attachments, and saved per-Channel target\nsettings; distributions carries each Channel's independent outcome.\nstatus is a lifecycle marker (draft until first scheduling intent,\nactive once distribution starts) and never a global success flag —\ndelivery state lives per Distribution. Deletion is a soft delete;\ndeleted Posts are not returned.\n",
  });

export const PostListResponse = z
  .strictObject({
    posts: z.array(Post),
    has_more: z.boolean(),
    limit: z.int().min(1),
    offset: z.int().min(0),
  })
  .meta({ id: "PostListResponse" });
