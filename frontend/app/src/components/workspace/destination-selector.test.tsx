// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { I18nProvider } from "@/lib/i18n";
import { platformAccountUnavailableReason } from "@/lib/platform-accounts";
import { DestinationSelector } from "./destination-selector";
import type { BrandProfile, PlatformAccount } from "@/types";

const alphaProfile: BrandProfile = {
  color: "#b91c1c",
  created_at: "2026-01-01T00:00:00.000Z",
  deleted_at: null,
  description: null,
  id: "00000000-0000-4000-8000-000000000001",
  name: "Alpha Brand",
  org_id: "00000000-0000-4000-8000-000000000010",
  purge_at: null,
  updated_at: "2026-01-01T00:00:00.000Z",
};

function account(overrides: Partial<PlatformAccount>): PlatformAccount {
  return {
    avatar_url: null,
    brand_profile_id: alphaProfile.id,
    capabilities: {
      accepted_mime_types: [],
      analytics: false,
      asset_types: [],
      comments: false,
      connect_available: false,
      max_caption_length: null,
      max_file_size: null,
      max_hashtags: null,
      max_media_count: null,
      max_video_duration_sec: null,
      min_media_count: 0,
      multi_asset_types: [],
      notes: [],
      platform: "tiktok",
      publish: false,
      reply: false,
    },
    connection_status: "connected",
    created_at: "2026-01-01T00:00:00.000Z",
    display_name: "Alpha TikTok",
    id: "00000000-0000-4000-8000-000000000011",
    last_synced_at: null,
    org_id: alphaProfile.org_id,
    platform: "tiktok",
    platform_user_id: "alpha-tiktok",
    rate_limit_budget: null,
    scopes: [],
    token_expires_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    username: null,
    ...overrides,
  };
}

afterEach(cleanup);

function renderSelector(status: PlatformAccount["connection_status"], selected = false) {
  const channel = account({ connection_status: status });
  return render(
    <I18nProvider>
      <DestinationSelector
        brandProfiles={[alphaProfile]}
        accounts={[channel]}
        selectedChannelIds={selected ? [channel.id] : []}
        onChannelToggle={() => {}}
        selectedProfileIds={[alphaProfile.id]}
        onProfilesChange={() => {}}
      />
    </I18nProvider>,
  );
}

describe("DestinationSelector channel availability", () => {
  it("offers a connected Channel as a pressed-toggle destination", () => {
    renderSelector("connected", true);

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-pressed", "true");
    expect(destination).not.toHaveAttribute("aria-disabled");
  });

  it("marks an expired Channel as unavailable", () => {
    renderSelector("expired");

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-disabled", "true");
    expect(destination).not.toHaveAttribute("aria-pressed");
    expect(destination).toHaveTextContent("Expired");
    expect(destination).not.toHaveTextContent("Disabled");
  });

  it("marks a revoked Channel as disabled", () => {
    renderSelector("revoked");

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-disabled", "true");
    expect(destination).toHaveTextContent("Disabled");
  });

  it("keeps an expiring Channel selectable", () => {
    renderSelector("expiring", true);

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-pressed", "true");
    expect(destination).not.toHaveTextContent("Expired");
    expect(destination).not.toHaveTextContent("Disabled");
  });
});

describe("platformAccountUnavailableReason", () => {
  it("explains revoked and reconnection statuses only", () => {
    expect(platformAccountUnavailableReason(account({ connection_status: "revoked" }))).toBe(
      "Channel is currently disabled",
    );
    expect(platformAccountUnavailableReason(account({ connection_status: "expired" }))).toBe(
      "Authentication expired — reconnection required",
    );
    expect(
      platformAccountUnavailableReason(account({ connection_status: "reconnect_required" })),
    ).toBe("Authentication expired — reconnection required");
    expect(
      platformAccountUnavailableReason(account({ connection_status: "connected" })),
    ).toBeNull();
    expect(platformAccountUnavailableReason(account({ connection_status: "expiring" }))).toBeNull();
  });
});
