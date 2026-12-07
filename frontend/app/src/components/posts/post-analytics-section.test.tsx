// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { PostAnalyticsSection } from "./post-analytics-section";
import type { PostAnalyticsSummary } from "./posts-helpers";

const state = vi.hoisted(() => ({
  isPending: false,
  isError: false,
  refetch: vi.fn(),
  data: [
    {
      snapshots: [
        {
          id: "s1",
          distribution_id: "d1",
          post_id: "p1",
          likes: 12,
          comments: 2,
          shares: 3,
          views: 250,
          reach: 100,
          impressions: 300,
          watch_time_sec: 0,
          snapshot_at: "2026-07-01T10:00:00Z",
        },
      ],
    },
  ],
}));
vi.mock("@/hooks/use-session-scope", () => ({
  useSessionScope: () => ({ isSignedIn: true, workspaceId: "w1" }),
}));
vi.mock("@/lib/queries", () => ({ usePostAnalyticsHistory: () => state }));

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

const summary: PostAnalyticsSummary = {
  awaiting: false,
  channels: [
    {
      id: "d1",
      label: "YouTube",
      platform: "youtube",
      analytics: {
        likes: 12,
        comments: 2,
        shares: 3,
        views: 250,
        reach: 100,
        impressions: 300,
        saves: null,
        clicks: null,
      },
    },
  ],
  metrics: [{ id: "views", value: 250 }],
  untracked: ["saves", "clicks"],
  visible: true,
};
afterEach(() => {
  cleanup();
  state.isError = false;
  state.isPending = false;
  state.refetch.mockClear();
});

describe("Post analytics timelines", () => {
  it("exposes engagement and exposure measurements separately, including a single snapshot", () => {
    render(<PostAnalyticsSection analytics={summary} />);
    const engagement = screen.getByRole("table", { name: "Engagement over time" });
    expect(within(engagement).getByRole("cell", { name: "12" })).toBeInTheDocument();
    expect(within(engagement).getByRole("cell", { name: "2" })).toBeInTheDocument();
    expect(within(engagement).getByRole("cell", { name: "3" })).toBeInTheDocument();
    const exposure = screen.getByRole("table", { name: "Reach & impressions over time" });
    expect(within(exposure).getByRole("cell", { name: "100" })).toBeInTheDocument();
    expect(within(exposure).getByRole("cell", { name: "300" })).toBeInTheDocument();
    expect(within(exposure).getByRole("columnheader", { name: "Views" })).toBeInTheDocument();
    expect(within(exposure).getByRole("cell", { name: "250" })).toBeInTheDocument();
  });
  it("holds both timelines open while history loads, without real measurements", () => {
    state.isPending = true;
    const { container } = render(<PostAnalyticsSection analytics={summary} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    const placeholder = container.querySelector("[data-measured-skeleton]");
    expect(placeholder).toHaveTextContent("Engagement over time");
    expect(placeholder).toHaveTextContent("Reach & impressions over time");
    expect(placeholder).not.toHaveTextContent("12");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("keeps failed history distinct from a measured zero and offers retry", () => {
    state.isError = true;
    render(<PostAnalyticsSection analytics={summary} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Analytics could not be loaded");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(state.refetch).toHaveBeenCalledOnce();
  });
  it("keeps media views available when reach and impressions are untracked", () => {
    render(
      <PostAnalyticsSection analytics={{ ...summary, untracked: ["reach", "impressions"] }} />,
    );
    const exposure = screen.getByRole("table", { name: "Reach & impressions over time" });
    expect(within(exposure).getByRole("cell", { name: "250" })).toBeInTheDocument();
    expect(within(exposure).queryByRole("columnheader", { name: "Reach" })).not.toBeInTheDocument();
    expect(
      within(exposure).queryByRole("columnheader", { name: "Impressions" }),
    ).not.toBeInTheDocument();
  });
});
