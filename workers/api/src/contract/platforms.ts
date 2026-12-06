import { isUuid, PLATFORM_IDS } from "@meltiply/domain";
import { z } from "zod";

import { AssetType } from "./assets";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const timestamp = z.string().meta({ format: "date-time" });
const uri = z.string().meta({ format: "uri" });
const uuid = z.string().meta({ format: "uuid" });

const accountRule = "account_id must be a non-empty string under 255 characters.";

const Platform = z
  .enum(PLATFORM_IDS, { error: "The platform is not supported." })
  .meta({ id: "Platform" });

const ConnectionStatus = z
  .enum(["connected", "expiring", "expired", "revoked", "reconnect_required"])
  .meta({ id: "ConnectionStatus" });

const PlatformCapability = z
  .strictObject({
    platform: Platform,
    connect_available: z.boolean(),
    asset_types: z.array(AssetType).meta({ uniqueItems: true }),
    publish: z.boolean(),
    analytics: z.boolean(),
    comments: z.boolean(),
    reply: z.boolean(),
    max_caption_length: z.int().min(0).nullable(),
    max_hashtags: z.int().min(0).nullable(),
    max_media_count: z.int().min(1).nullable().meta({
      description:
        "Authoritative per-Platform bound on the number of media\nattachments one target Channel accepts. schedulePost validates\neach target's resolved attachment set against this limit; null\nmeans the Platform publishes no usable media bound.\n",
    }),
    min_media_count: z.int().min(0).nullable().meta({
      description:
        "Minimum attachments one target Channel requires to publish. 0\npermits a text-only publication; 1 or more makes media\nmandatory. Text-only permission lives here because AssetType no\nlonger enumerates a text kind. null means no usable bound.\n",
    }),
    multi_asset_types: z.array(AssetType).meta({ uniqueItems: true }).nullable().meta({
      description:
        "Media kinds permitted inside a publication carrying more than\none attachment. An empty list (or null) means the Platform\npublishes no multi-attachment composition. schedulePost rejects\nany target whose resolved attachment set violates these bounds\nand reports that Channel without discarding the shared Post.\n",
    }),
    max_file_size: z.int().min(1).nullable(),
    max_video_duration_sec: z.number().min(0).nullable(),
    accepted_mime_types: z.array(z.string()).meta({ uniqueItems: true }),
    notes: z.array(z.string()),
  })
  .meta({ id: "PlatformCapability" });

const PlatformCapabilitiesResponse = z
  .strictObject({ capabilities: z.array(PlatformCapability) })
  .meta({ id: "PlatformCapabilitiesResponse" });

const RateLimitBudget = z
  .strictObject({
    remaining: z.int().min(0).nullable(),
    percent_used: z.int().min(0).max(100).nullable(),
    resets_at: timestamp.nullable(),
  })
  .meta({ id: "RateLimitBudget" });

const PlatformAccount = z
  .strictObject({
    id: uuid,
    org_id: uuid,
    brand_profile_id: z
      .string()
      .meta({ description: "Brand Profile that owns this Channel.", format: "uuid" }),
    platform: Platform,
    platform_user_id: z.string().meta({
      description:
        "Provider-side account identity. Globally unique per platform: the\nsame external account cannot connect to another Brand Profile or\nWorkspace until it is locally disconnected.\n",
    }),
    display_name: z.string().nullable(),
    username: z
      .string()
      .max(255)
      .nullable()
      .meta({ description: "External provider handle or vanity username, if known." }),
    avatar_url: uri.nullable(),
    connection_status: ConnectionStatus,
    token_expires_at: timestamp.nullable(),
    last_synced_at: timestamp.nullable(),
    scopes: z.array(z.string()).meta({ uniqueItems: true }),
    capabilities: PlatformCapability,
    rate_limit_budget: z.lazy(() => RateLimitBudget).nullable(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "PlatformAccount" });

const PlatformAccountsResponse = z
  .strictObject({ accounts: z.array(PlatformAccount) })
  .meta({ id: "PlatformAccountsResponse" });

const OAuthStartResponse = z
  .strictObject({ authorization_url: uri })
  .meta({ id: "OAuthStartResponse" });

const OAuthSelectionAccount = z
  .strictObject({
    id: z
      .string()
      .min(1)
      .max(255)
      .meta({ description: "External provider account or Page identifier." }),
    display_name: z
      .string()
      .nullable()
      .meta({ description: "Human-readable display name of the account or Page." }),
    username: z
      .string()
      .max(255)
      .nullable()
      .meta({ description: "External provider handle or vanity username, if known." }),
    avatar_url: uri
      .nullable()
      .meta({ description: "Public avatar or profile picture URL, if available." }),
  })
  .meta({ id: "OAuthSelectionAccount" });

const selectionId = z.string().meta({
  description: "Opaque OAuth selection session identifier.",
  maxLength: 256,
  minLength: 16,
});

const OAuthSelection = z
  .strictObject({
    id: selectionId,
    platform: Platform,
    expires_at: timestamp.meta({ description: "Expiration timestamp for this selection ticket." }),
    accounts: z
      .array(OAuthSelectionAccount)
      .max(1000)
      .meta({ description: "Discovered accounts available for selection." }),
  })
  .meta({ id: "OAuthSelection" });

const OAuthSelectionConfirmRequest = z
  .strictObject({
    account_id: z
      .string({ error: "account_id must be a string." })
      .trim()
      .min(1, accountRule)
      .max(255, accountRule)
      .meta({ description: "External provider account or Page identifier to connect." }),
    brand_profile_id: z
      .string({ error: "brand_profile_id must be a string." })
      .refine(isUuid, "brand_profile_id must be a valid UUID.")
      .meta({
        description: "Active Brand Profile that will own the connected Channel.",
        format: "uuid",
      }),
  })
  .meta({ id: "OAuthSelectionConfirmRequest" });

const TikTokPrivacyLevel = z
  .enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"])
  .meta({ id: "TikTokPrivacyLevel" });

const TikTokCreatorProfile = z
  .strictObject({
    display_name: z.string().min(1).max(500),
    username: z.string().min(1).max(255),
    avatar_url: uri.nullable(),
  })
  .meta({ id: "TikTokCreatorProfile" });

const TikTokPublishingRequirements = z
  .strictObject({
    platform: z.literal("tiktok").meta({ const: "tiktok" }),
    creator: TikTokCreatorProfile,
    privacy_levels: z.array(TikTokPrivacyLevel).min(1).max(4).meta({ uniqueItems: true }),
    comment_allowed: z.boolean(),
    duet_allowed: z.boolean(),
    stitch_allowed: z.boolean(),
    max_video_duration_sec: z.int().min(1).max(600),
  })
  .meta({ id: "TikTokPublishingRequirements" });

const PublishingRequirements = z
  .discriminatedUnion("platform", [TikTokPublishingRequirements])
  .meta({ id: "PublishingRequirements" });

const platformParams = z.object({ platform: Platform });

const accountParams = z.object({
  account_id: z
    .string()
    .refine(isUuid, "account_id must be a valid UUID.")
    .meta({ format: "uuid" }),
});

const selectionParams = z.object({ selection_id: selectionId });

const accountsQuery = z.object({
  brand_profile_id: z
    .string()
    .refine(isUuid, "brand_profile_id must be a valid UUID.")
    .meta({
      description:
        "Restricts the result to one Brand Profile. When omitted, the operation\nreturns the workspace-wide aggregate across all active Brand Profiles\n(the read-only All Brand Profiles view).\n",
      format: "uuid",
    })
    .optional(),
});

const callbackQuery = z.object({
  state: z.string().trim().min(16),
  code: z.string().optional(),
  error: z.string().optional(),
});

export const listPlatformCapabilities = defineQuery({
  method: "get",
  path: "/platforms/capabilities",
  operationId: "listPlatformCapabilities",
  summary: "List authoritative provider capabilities",
  params: noInput,
  query: noInput,
  status: 200,
  success: {
    description: "Capability rows for every known platform.",
    schema: PlatformCapabilitiesResponse,
  },
  errors: [401],
});

export const listPlatformAccounts = defineQuery({
  method: "get",
  path: "/platforms",
  operationId: "listPlatformAccounts",
  summary: "List connected accounts for the active organization",
  params: noInput,
  query: accountsQuery,
  status: 200,
  success: { description: "Connected platform accounts.", schema: PlatformAccountsResponse },
  errors: [401],
});

export const startPlatformOAuth = defineQuery({
  method: "get",
  path: "/platforms/{platform}/connect",
  operationId: "startPlatformOAuth",
  summary: "Start provider OAuth",
  description:
    "Begins the provider authorization handoff. No Brand Profile is selected\nyet: the callback discovers the authorized account(s), stages a\nshort-lived pending assignment session, and returns the browser to the\nChannel assignment view. The chosen Brand Profile is supplied when the\nassignment is confirmed, immediately before the Channel is persisted.\n",
  params: platformParams,
  query: noInput,
  status: 200,
  success: {
    description: "Provider authorization URL for authenticated browser clients.",
    schema: OAuthStartResponse,
  },
  redirect: { status: 307, description: "Redirect to the provider authorization URL." },
  errors: [400, 401, 403, 409, 422, 503],
});

export const completePlatformOAuth = defineQuery({
  method: "get",
  path: "/platforms/{platform}/callback",
  operationId: "completePlatformOAuth",
  summary: "Complete provider OAuth with consume-once state",
  description:
    "Completes the provider OAuth exchange using consume-once state. The\nauthorized account or accounts are staged in a short-lived pending\nassignment session; no Channel is persisted until the user selects an\naccount (when the provider returns more than one) and the Brand Profile\nthat should own it. Redirects (302) to the Channel assignment view\n(/channels/connect?selection_id={selection_id}) with the provider\noutcome query appended.\n",
  public: true,
  params: platformParams,
  query: callbackQuery,
  status: 302,
  success: {
    description:
      "Redirect to the Channel assignment view\n(/channels/connect?oauth=select_account&provider={platform}&selection_id={selection_id})\nwith the provider outcome appended. No Channel is persisted before the\nuser confirms the account and its owning Brand Profile.\n",
    schema: noInput,
  },
  errors: [503],
});

export const getOAuthSelection = defineQuery({
  method: "get",
  path: "/oauth-selections/{selection_id}",
  operationId: "getOAuthSelection",
  summary: "Get pending OAuth account assignment session",
  description:
    "Retrieves the public candidate accounts discovered during OAuth authorization\nfor explicit account and Brand Profile selection. Only metadata is returned;\nexternal credentials remain encrypted server-side in durable state.\n",
  params: selectionParams,
  query: noInput,
  status: 200,
  success: { description: "Pending OAuth account selection session.", schema: OAuthSelection },
  errors: [401, 403, 404],
});

export const cancelOAuthSelection = defineMutation({
  method: "delete",
  path: "/oauth-selections/{selection_id}",
  operationId: "cancelOAuthSelection",
  summary: "Cancel pending OAuth account selection session",
  description:
    "Discards a pending OAuth account selection session and its retained\ncredentials. Cancellation is idempotent and guarantees no platform\naccount is connected.\n",
  params: selectionParams,
  body: noInput,
  status: 204,
  success: {
    description: "OAuth account selection session cancelled and discarded.",
    schema: noInput,
  },
  errors: [401, 404],
});

export const confirmOAuthSelection = defineMutation({
  method: "post",
  path: "/oauth-selections/{selection_id}/confirm",
  operationId: "confirmOAuthSelection",
  summary: "Confirm and connect chosen platform account",
  description:
    "Completes the pending OAuth assignment session by persisting exactly one\nchosen candidate account under the requested Brand Profile. The profile\nmust be active in the workspace and must not already own a Channel of\nthe same Platform.\n",
  params: selectionParams,
  body: OAuthSelectionConfirmRequest,
  status: 204,
  success: { description: "Chosen account connected to the Brand Profile.", schema: noInput },
  errors: [400, 401, 403, 404, 409, 503],
});

export const disconnectPlatformAccount = defineMutation({
  method: "delete",
  path: "/platforms/{account_id}",
  operationId: "disconnectPlatformAccount",
  summary: "Disconnect a platform account",
  description:
    "Removes the Channel from its Brand Profile and cancels its scheduled\nDistributions immediately. Remote provider revocation is attempted and\nretried durably in the background; a failed revocation never restores\nlocal use.\n",
  params: accountParams,
  body: noInput,
  status: 204,
  success: { description: "Account disconnected.", schema: noInput },
  errors: [401, 404, 409],
});

export const getPlatformPublishingRequirements = defineQuery({
  method: "get",
  path: "/platforms/{account_id}/publishing-requirements",
  operationId: "getPlatformPublishingRequirements",
  summary: "Get current provider publication requirements for an account",
  params: accountParams,
  query: noInput,
  status: 200,
  success: {
    description: "Current normalized creator and publication requirements.",
    schema: PublishingRequirements,
  },
  errors: [401, 404, 409, 422, 429, 502, 503],
});

export const platformRoutes: RouteFamily = {
  tag: "Platforms",
  prefix: "/platforms",
  additionalPrefixes: ["/oauth-selections"],
  pathParameters: {
    account_id: "AccountId",
    platform: "Platform",
    selection_id: "SelectionId",
  },
  queryParameters: { brand_profile_id: "BrandProfileId" },
  operations: [
    listPlatformCapabilities,
    listPlatformAccounts,
    startPlatformOAuth,
    completePlatformOAuth,
    getOAuthSelection,
    cancelOAuthSelection,
    confirmOAuthSelection,
    disconnectPlatformAccount,
    getPlatformPublishingRequirements,
  ],
};
