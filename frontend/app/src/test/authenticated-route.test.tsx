// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { act } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { routeTree } from "@/routeTree.gen";

const currentUserBody = {
  active_organization: { id: "org-1", name: "Shared Studio", role: "admin", slug: "shared" },
  avatar_url: null,
  created_at: "2026-01-01T00:00:00.000Z",
  display_name: "User",
  email: "user@example.com",
  id: "user-1",
  is_installation_owner: false,
  updated_at: "2026-01-01T00:00:00.000Z",
};

const signedInSessionBody = {
  session: {
    expiresAt: "2099-01-01T00:00:00.000Z",
    id: "session-1",
    userId: "user-1",
  },
  user: { id: "user-1", email: "user@example.com", name: "User" },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const server = setupServer(
  http.post("/__frontend-telemetry", () => new HttpResponse(null, { status: 204 })),
);

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

function createAuthedRouter(pathname: string) {
  const queryClient = new QueryClient();
  const router = createRouter({
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [pathname] }),
    routeTree,
  });
  return { queryClient, router };
}

describe("authenticated route gate", () => {
  it("fetches the current user while the session check is still pending", async () => {
    const sessionGate = deferred<void>();
    let sessionRequestSeen = false;
    let currentUserRequests = 0;
    server.use(
      http.get("http://localhost:8787/api/auth/get-session", async () => {
        sessionRequestSeen = true;
        await sessionGate.promise;
        return HttpResponse.json(signedInSessionBody);
      }),
      http.get("http://localhost:8787/api/v1/users/me", () => {
        currentUserRequests += 1;
        return HttpResponse.json(currentUserBody);
      }),
      http.get("http://localhost:8787/api/v1/brand-profiles", () =>
        HttpResponse.json({ profiles: [] }),
      ),
      http.get("http://localhost:8787/api/v1/platforms", () => HttpResponse.json({ accounts: [] })),
      http.get("http://localhost:8787/api/v1/posts", () =>
        HttpResponse.json({ has_more: false, posts: [] }),
      ),
    );

    const { router } = createAuthedRouter("/posts");
    const loading = act(async () => {
      await router.load();
    });
    try {
      await vi.waitFor(() => {
        expect(sessionRequestSeen).toBe(true);
        expect(currentUserRequests).toBeGreaterThan(0);
      });
    } finally {
      sessionGate.resolve();
    }
    await loading;

    expect(router.state.location.pathname).toBe("/posts");
    expect(currentUserRequests).toBe(1);
  });

  it("still redirects a signed-out visit to sign-in after overlapping probes", async () => {
    let sessionReads = 0;
    server.use(
      http.get("http://localhost:8787/api/auth/get-session", () => {
        sessionReads += 1;
        return HttpResponse.json({});
      }),
      http.get("http://localhost:8787/api/v1/users/me", () =>
        HttpResponse.json({ message: "unauthorized" }, { status: 401 }),
      ),
      http.get("http://localhost:8787/api/auth/setup-status", () =>
        HttpResponse.json({ initialized: true, deploymentMode: "selfhost" }),
      ),
    );

    const { router } = createAuthedRouter("/posts?status=draft");
    await act(async () => {
      await router.load();
    });

    expect(router.state.location.pathname).toBe("/sign-in");
    expect(router.state.location.search).toEqual({ redirect: "/posts?status=draft" });
    expect(sessionReads).toBeGreaterThan(0);
  });

  it("redirects a signed-out visit without waiting for the overlapped current-user fetch", async () => {
    const currentUserGate = deferred<void>();
    server.use(
      http.get("http://localhost:8787/api/auth/get-session", () => HttpResponse.json({})),
      http.get("http://localhost:8787/api/v1/users/me", async () => {
        await currentUserGate.promise;
        return HttpResponse.json({ message: "unauthorized" }, { status: 401 });
      }),
      http.get("http://localhost:8787/api/auth/setup-status", () =>
        HttpResponse.json({ initialized: true, deploymentMode: "selfhost" }),
      ),
    );

    const { router } = createAuthedRouter("/posts?status=draft");
    const loading = act(async () => {
      await router.load();
    });
    try {
      await vi.waitFor(() => {
        expect(router.state.location.pathname).toBe("/sign-in");
      });
    } finally {
      currentUserGate.resolve();
    }
    await loading;

    expect(router.state.location.pathname).toBe("/sign-in");
    expect(router.state.location.search).toEqual({ redirect: "/posts?status=draft" });
  });
});
