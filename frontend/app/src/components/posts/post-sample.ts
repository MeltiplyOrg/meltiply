import type { ChannelIntegration } from "@/api/types";
import type { BrandProfile, Distribution, Post } from "@/types";

import { toPostRow } from "./post-row";

const sampleDate = "2026-01-15T12:00:00Z";
const sampleOrgId = "00000000-0000-4000-8000-000000000000";
const sampleProfileId = "00000000-0000-4000-8000-000000000001";
const samplePlatforms = ["facebook", "instagram"] as const;

export const SAMPLE_BRAND_PROFILES: BrandProfile[] = [
  {
    id: sampleProfileId,
    org_id: sampleOrgId,
    name: "Sample profile",
    description: null,
    color: "#0369a1",
    deleted_at: null,
    purge_at: null,
    created_at: sampleDate,
    updated_at: sampleDate,
  },
];

const sampleIntegrations = new Map<string, ChannelIntegration>(
  samplePlatforms.map((platform) => [
    platform,
    {
      id: platform,
      platformUserId: platform,
      name: platform,
      providerIdentifier: platform,
      type: "social",
      disabled: false,
      refreshNeeded: false,
      brandProfileId: sampleProfileId,
    },
  ]),
);

function sampleDistribution(postId: string, platform: Distribution["platform"]): Distribution {
  return {
    id: `${postId}-${platform}`,
    brand_profile_id: sampleProfileId,
    org_id: sampleOrgId,
    post_id: postId,
    platform_account_id: platform,
    platform,
    status: "published",
    scheduled_at: null,
    published_at: sampleDate,
    platform_post_id: null,
    platform_url: null,
    publication: null,
    title_override: null,
    description_override: null,
    hashtags: [],
    attempt_count: 1,
    last_attempt_at: sampleDate,
    next_attempt_at: null,
    failure: null,
    created_at: sampleDate,
    updated_at: sampleDate,
  };
}

function samplePost(id: string): Post {
  return {
    id,
    org_id: sampleOrgId,
    brand_profile_id: sampleProfileId,
    title: "",
    default_text: "A sample caption about as long as a typical post",
    status: "active",
    revision: 1,
    attachments: [],
    targets: [],
    distributions: samplePlatforms.map((platform) => sampleDistribution(id, platform)),
    queue_membership: null,
    analytics: {
      likes: 128,
      comments: 24,
      shares: 12,
      saves: null,
      clicks: null,
      views: 2048,
      impressions: null,
      reach: null,
    },
    distribution_analytics: [],
    created_at: sampleDate,
    updated_at: sampleDate,
  };
}

export const SAMPLE_POST_ROWS = Array.from({ length: 12 }, (_, index) =>
  toPostRow(samplePost(`sample-post-${index + 1}`), sampleIntegrations),
);
