// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { contractSuccessBody } from "@/test/contract-fixtures";
import type { Distribution, Post } from "@/types";
import { queryKeys, usePosts } from "./queries";

// Hook-level coverage restored after #334: the pure-function tests in
// browser-cache.test.tsx cover the polling decision, these cover the wiring
// (hook clock tracking, fetch halt/resume). Network is served by MSW (the
// ratchet-approved seam); handlers only count requests, assertions run in
// the test bodies.

const scope = { isSignedIn: true, workspaceId: "workspace-a", brandProfileId: null };
let client: QueryClient;

const postFixture = contractSuccessBody<Post>("getPost");
const distributionFixture = contractSuccessBody<Distribution>("getDistribution");

function makePost(
  id: string,
  status: Distribution["status"],
  timestamp: string,
  scheduledAt: string | null = null,
): Post {
  return {
    ...postFixture,
    id,
    attachments: [],
    updated_at: timestamp,
    distributions: [
      {
        ...distributionFixture,
        post_id: id,
        status,
        scheduled_at: scheduledAt,
        updated_at: timestamp,
      },
    ],
  };
}

async function waitForStatus(assertion: () => void): Promise<void> {
  await vi.waitFor(async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    assertion();
  });
}

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

describe("post progress polling at hook level", () => {
  it("halts when the progress result is terminal even if the cached row is newer, then resumes after a retry refresh", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const counts = { list: 0, detail: 0 };
    let listPost = makePost("retry-post", "processing", "2026-01-01T00:00:00.000Z");
    let detailPost = makePost("retry-post", "failed", "2026-01-02T00:00:00.000Z");
    const server = setupServer(
      http.all("*", ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.includes("__frontend-telemetry"))
          return HttpResponse.text(null, { status: 204 });
        if (url.pathname.endsWith("/retry-post")) {
          counts.detail += 1;
          return HttpResponse.json(detailPost);
        }
        counts.list += 1;
        return HttpResponse.json({ posts: [listPost], has_more: false, limit: 60, offset: 0 });
      }),
    );
    server.listen({ onUnhandledFrame: "error" });
    onTestFinished(() => server.close());

    const view = renderHook(() => usePosts(scope), { wrapper: Wrapper });
    await waitForStatus(() =>
      expect(view.result.current.data?.[0]?.distributions[0]?.status).toBe("failed"),
    );
    const haltedAt = counts.detail;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(counts.detail).toBe(haltedAt);

    // Retry: the collection is refreshed back to processing after the
    // terminal result, so polling must resume, then halt at published.
    listPost = makePost("retry-post", "processing", "2026-01-03T00:00:00.000Z");
    detailPost = makePost("retry-post", "published", "2026-01-04T00:00:00.000Z");
    await act(async () => {
      await client.invalidateQueries({ queryKey: queryKeys.posts() });
    });
    await waitForStatus(() =>
      expect(view.result.current.data?.[0]?.distributions[0]?.status).toBe("processing"),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await waitForStatus(() =>
      expect(view.result.current.data?.[0]?.distributions[0]?.status).toBe("published"),
    );
    const settledAt = counts.detail;
    expect(settledAt).toBeGreaterThan(haltedAt);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(counts.detail).toBe(settledAt);
  });

  it("starts polling a scheduled Post only when the hook clock reaches its scheduled time", async () => {
    vi.useFakeTimers();
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(start);
    const scheduledAt = new Date(start + 25_000).toISOString();
    const scheduledPost = makePost(
      "due-post",
      "scheduled",
      "2026-01-01T00:00:00.000Z",
      scheduledAt,
    );
    const publishedPost = makePost(
      "due-post",
      "published",
      "2026-01-01T00:01:00.000Z",
      scheduledAt,
    );
    const counts = { list: 0, detail: 0 };
    const server = setupServer(
      http.all("*", ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.includes("__frontend-telemetry"))
          return HttpResponse.text(null, { status: 204 });
        if (url.pathname.endsWith("/due-post")) {
          counts.detail += 1;
          // First progress read still shows the due scheduled distribution;
          // polling must continue on the due-work predicate alone.
          return HttpResponse.json(counts.detail === 1 ? scheduledPost : publishedPost);
        }
        counts.list += 1;
        return HttpResponse.json({ posts: [scheduledPost], has_more: false, limit: 60, offset: 0 });
      }),
    );
    server.listen({ onUnhandledFrame: "error" });
    onTestFinished(() => server.close());

    const view = renderHook(() => usePosts(scope), { wrapper: Wrapper });
    await waitForStatus(() => expect(counts.list).toBeGreaterThanOrEqual(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    // Hook clock ticks at +10s/+20s but the post is not due until +25s.
    expect(counts.detail).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await waitForStatus(() => expect(counts.detail).toBeGreaterThanOrEqual(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await waitForStatus(() =>
      expect(view.result.current.data?.[0]?.distributions[0]?.status).toBe("published"),
    );
    expect(counts.detail).toBeGreaterThanOrEqual(2);
    const settledAt = counts.detail;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(counts.detail).toBe(settledAt);
  });

  it("halts polling when a terminal progress result is discarded by the stale-row guard", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const counts = { list: 0, detail: 0 };
    const pending = makePost("pending-post", "processing", "2026-01-02T00:00:00.000Z");
    const publishedStale = makePost("pending-post", "published", "2026-01-01T00:00:00.000Z");
    const server = setupServer(
      http.all("*", ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.includes("__frontend-telemetry"))
          return HttpResponse.text(null, { status: 204 });
        if (url.pathname.endsWith("/pending-post")) {
          counts.detail += 1;
          return HttpResponse.json(publishedStale);
        }
        counts.list += 1;
        return HttpResponse.json({ posts: [pending], has_more: false, limit: 60, offset: 0 });
      }),
    );
    server.listen({ onUnhandledFrame: "error" });
    onTestFinished(() => server.close());

    const view = renderHook(() => usePosts(scope), { wrapper: Wrapper });
    await waitForStatus(() => expect(counts.detail).toBeGreaterThanOrEqual(1));
    const settledAt = counts.detail;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(counts.detail).toBe(settledAt);
    // The stale-row guard keeps the cached (newer) row on screen; only the
    // polling stops.
    expect(view.result.current.data?.[0]?.distributions[0]?.status).toBe("processing");
  });
});
