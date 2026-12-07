// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { authSessionQueryKey } from "@/lib/auth-session";
import { queryKeys } from "@/lib/queries";
import { routeTree } from "@/routeTree.gen";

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
    id: "user-1",
    email: "user@example.com",
    name: "User",
    is_installation_owner: false,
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
    const location = await loadLocation("/posts?status=draft", { signedIn: false });
    expect(location.pathname).toBe("/sign-in");
    expect(location.router.state.location.search).toEqual({ redirect: "/posts?status=draft" });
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
