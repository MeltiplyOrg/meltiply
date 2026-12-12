// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { authSessionQueryKey } from "@/lib/auth-session";
import { queryKeys } from "@/lib/queries";
import { routeTree } from "@/routeTree.gen";

const authServer = setupServer(
  http.all("http://localhost:8787/api/*", ({ request }) => {
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/posts")) return HttpResponse.json({ has_more: false, posts: [] });
    if (pathname.endsWith("/users/me"))
      return HttpResponse.json({
        active_organization: { id: "org-1", name: "Shared Studio", role: "admin", slug: "shared" },
        avatar_url: null,
        created_at: "2026-01-01T00:00:00.000Z",
        display_name: "User",
        email: "user@example.com",
        id: "user-1",
        is_installation_owner: false,
        updated_at: "2026-01-01T00:00:00.000Z",
      });
    if (pathname.endsWith("/brand-profiles")) return HttpResponse.json({ profiles: [] });
    if (pathname.endsWith("/platforms")) return HttpResponse.json({ accounts: [] });
    return HttpResponse.json({});
  }),
  http.post("/__frontend-telemetry", () => new HttpResponse(null, { status: 204 })),
);

beforeAll(() => {
  authServer.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  cleanup();
  authServer.resetHandlers();
});

afterAll(() => {
  authServer.close();
});

async function loadLocation(pathname: string, options: { signedIn?: boolean } = {}) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(
    authSessionQueryKey,
    options.signedIn === false
      ? null
      : {
          user: { id: "user-1", email: "user@example.com", name: "User" },
          session: { id: "session-1" },
        },
  );
  queryClient.setQueryData(queryKeys.currentUser(), {
    active_organization: { id: "org-1", name: "Shared Studio", role: "admin", slug: "shared" },
    avatar_url: null,
    created_at: "2026-01-01T00:00:00.000Z",
    display_name: "User",
    email: "user@example.com",
    id: "user-1",
    is_installation_owner: false,
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  const router = createRouter({
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [pathname] }),
    routeTree,
  });
  await act(() => router.load());
  return {
    href: router.state.location.href,
    pathname: router.state.location.pathname,
    queryClient,
    routeIds: router.state.matches.map((match) => match.routeId),
    router,
  };
}

describe("application routes", () => {
  it.each(["/", "/missing", "/missing/deep"])("redirects %s to Posts", async (pathname) => {
    const location = await loadLocation(pathname);
    render(
      <QueryClientProvider client={location.queryClient}>
        <RouterProvider router={location.router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(location.router.state.location.pathname).toBe("/posts"));
    expect(location.router.state.matches.map((match) => match.routeId)).toContain(
      "/_authenticated/posts",
    );
  });

  it.each(["/sign-in", "/sign-in/callback"])("keeps %s on the sign-in route", async (pathname) => {
    const location = await loadLocation(pathname);
    expect(location.pathname).toBe(pathname);
    expect(location.routeIds.some((routeId) => routeId.startsWith("/sign-in"))).toBe(true);
  });

  it("validates the sign-in redirect and link state", async () => {
    const location = await loadLocation("/sign-in?redirect=%2Fdevice&error");
    expect(location.router.state.matches.at(-1)?.search).toEqual({
      error: true,
      redirect: "/device",
    });
  });

  it("redirects an unauthenticated workspace load to sign-in with its destination", async () => {
    let sessionReads = 0;
    authServer.use(
      http.get("http://localhost:8787/api/auth/setup-status", () =>
        HttpResponse.json({ initialized: true, deploymentMode: "selfhost" }),
      ),
      http.post("http://localhost:8787/api/auth/sign-in/email", () =>
        HttpResponse.json({
          token: "fresh-token",
          user: { id: "user-1", email: "user@example.com", name: "User" },
        }),
      ),
      http.get("http://localhost:8787/api/auth/get-session", () => {
        sessionReads += 1;
        return HttpResponse.json({});
      }),
    );
    const location = await loadLocation("/posts?status=draft", { signedIn: false });
    expect(location.pathname).toBe("/sign-in");
    expect(location.router.state.location.search).toEqual({ redirect: "/posts?status=draft" });
    expect(sessionReads).toBeGreaterThan(0);
  });

  it("signs in cleanly after a cached signed-out session", async () => {
    let sessionReads = 0;
    authServer.use(
      http.get("http://localhost:8787/api/auth/setup-status", () =>
        HttpResponse.json({ initialized: true, deploymentMode: "selfhost" }),
      ),
      http.post("http://localhost:8787/api/auth/sign-in/email", () =>
        HttpResponse.json({
          token: "fresh-token",
          user: { id: "user-1", email: "user@example.com", name: "User" },
        }),
      ),
      http.get("http://localhost:8787/api/auth/get-session", () => {
        sessionReads += 1;
        return HttpResponse.json({
          session: {
            expiresAt: "2099-01-01T00:00:00.000Z",
            id: "session-1",
            userId: "user-1",
          },
          user: { id: "user-1", email: "user@example.com", name: "User" },
        });
      }),
    );
    const queryClient = new QueryClient();
    queryClient.setQueryData(authSessionQueryKey, null);
    queryClient.setQueryData(queryKeys.currentUser(), {
      id: "user-1",
      email: "user@example.com",
      name: "User",
      is_installation_owner: false,
    });
    const router = createRouter({
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: ["/sign-in"] }),
      routeTree,
    });
    await act(() => router.load());
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await screen.findByLabelText("Email address");
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/posts"));
    expect(router.state.location.pathname).not.toBe("/sign-in");
    await waitFor(() => expect(sessionReads).toBeGreaterThan(0));
  });

  it("clears user A private cache when signing in as user B through a fresh auth boundary", async () => {
    authServer.use(
      http.get("http://localhost:8787/api/auth/setup-status", () =>
        HttpResponse.json({ initialized: true, deploymentMode: "selfhost" }),
      ),
      http.post("http://localhost:8787/api/auth/sign-in/email", () =>
        HttpResponse.json({
          token: "user-b-token",
          user: { id: "user-2", email: "b@example.com", name: "User B" },
        }),
      ),
      http.get("http://localhost:8787/api/auth/get-session", () =>
        HttpResponse.json({
          session: {
            expiresAt: "2099-01-01T00:00:00.000Z",
            id: "session-2",
            userId: "user-2",
          },
          user: { id: "user-2", email: "b@example.com", name: "User B" },
        }),
      ),
      http.get("http://localhost:8787/api/v1/users/me", () =>
        HttpResponse.json({
          active_organization: {
            id: "org-2",
            name: "User B Studio",
            role: "admin",
            slug: "user-b",
          },
          avatar_url: null,
          created_at: "2026-01-01T00:00:00.000Z",
          display_name: "User B",
          email: "b@example.com",
          id: "user-2",
          is_installation_owner: false,
          updated_at: "2026-01-01T00:00:00.000Z",
        }),
      ),
    );
    const queryClient = new QueryClient();
    queryClient.setQueryData(authSessionQueryKey, {
      session: { id: "session-1", userId: "user-1" },
      user: { id: "user-1", email: "a@example.com", name: "User A" },
    });
    queryClient.setQueryData(queryKeys.currentUser(), {
      active_organization: { id: "org-1", name: "User A Studio", role: "admin", slug: "user-a" },
      avatar_url: null,
      created_at: "2026-01-01T00:00:00.000Z",
      display_name: "User A",
      email: "a@example.com",
      id: "user-1",
      is_installation_owner: false,
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    queryClient.setQueryData(["posts"], { owner: "user-1" });
    const cachedBefore = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    );
    expect(cachedBefore).toContain("user-1");
    const router = createRouter({
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: ["/sign-in"] }),
      routeTree,
    });
    await act(() => router.load());
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await screen.findByLabelText("Email address");
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "b@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/posts"));
    await waitFor(() =>
      expect(queryClient.getQueryData(queryKeys.currentUser())).toMatchObject({ id: "user-2" }),
    );
    const cachedAfter = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    );
    expect(cachedAfter).not.toContain("user-1");
    expect(cachedAfter).not.toContain("a@example.com");
  });

  it("validates draft search for the Posts loader and rejects other status values", async () => {
    const draft = await loadLocation("/posts?status=draft");
    const draftMatch = draft.router.state.matches.find(
      (match) => match.routeId === "/_authenticated/posts",
    );
    expect(draftMatch?.search.status).toBe("draft");
    expect(draftMatch?.loaderDeps).toEqual({ status: "draft" });

    const all = await loadLocation("/posts?status=published");
    const allMatch = all.router.state.matches.find(
      (match) => match.routeId === "/_authenticated/posts",
    );
    expect(allMatch?.search.status).toBe("published");
    expect(allMatch?.loaderDeps).toEqual({ status: undefined });
  });

  it("matches channel connection outside the authenticated workspace shell", async () => {
    const location = await loadLocation("/channels/connect?selection_id=ticket-1");
    expect(location.pathname).toBe("/channels/connect");
    expect(location.routeIds).toContain("/channels/connect");
    expect(location.routeIds).not.toContain("/_authenticated");
  });
});
