// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type * as I18nModule from "@/lib/i18n";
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

const workspace = vi.hoisted(() => ({
  brandProfiles: [] as BrandProfile[],
  integrations: [] as PlatformAccount[],
  selectedChannelIds: [] as string[],
  toggleChannelSelection: vi.fn(),
}));

vi.mock("@/context/workspace.context", () => ({
  useWorkspace: () => workspace,
}));
vi.mock("@/lib/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof I18nModule>();
  return {
    ...actual,
    useI18n: () => ({
      language: "en" as const,
      t: (value: string, values?: Record<string, string | number>) =>
        actual.translate("en", value, values),
    }),
  };
});

import { platformAccountUnavailableReason } from "@/lib/platform-accounts";
import { DestinationSelector } from "./destination-selector";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  workspace.brandProfiles = [];
  workspace.integrations = [];
  workspace.selectedChannelIds = [];
});

function renderSelector() {
  workspace.brandProfiles = [alphaProfile];
  return render(
    <DestinationSelector selectedProfileIds={[alphaProfile.id]} onProfilesChange={() => {}} />,
  );
}

describe("DestinationSelector channel availability", () => {
  it("offers a connected Channel as a pressed-toggle destination", () => {
    workspace.integrations = [account({})];
    workspace.selectedChannelIds = ["00000000-0000-4000-8000-000000000011"];
    renderSelector();

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-pressed", "true");
    expect(destination).not.toHaveAttribute("aria-disabled");
  });

  it("marks an expired Channel as unavailable", () => {
    workspace.integrations = [account({ connection_status: "expired" })];
    renderSelector();

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-disabled", "true");
    expect(destination).not.toHaveAttribute("aria-pressed");
    expect(destination).toHaveTextContent("Expired");
    expect(destination).not.toHaveTextContent("Disabled");
  });

  it("marks a revoked Channel as disabled", () => {
    workspace.integrations = [account({ connection_status: "revoked" })];
    renderSelector();

    const destination = screen.getByRole("button", { name: /Alpha TikTok/ });
    expect(destination).toHaveAttribute("aria-disabled", "true");
    expect(destination).toHaveTextContent("Disabled");
  });

  it("keeps an expiring Channel selectable", () => {
    workspace.integrations = [account({ connection_status: "expiring" })];
    workspace.selectedChannelIds = ["00000000-0000-4000-8000-000000000011"];
    renderSelector();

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
