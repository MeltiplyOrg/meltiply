// @vitest-environment jsdom

import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { routeTree } from "@/routeTree.gen";

async function loadLocation(pathname: string) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [pathname] }),
    routeTree,
  });
  await act(() => router.load());
  return {
    href: router.state.location.href,
    pathname: router.state.location.pathname,
    routeIds: router.state.matches.map((match) => match.routeId),
    router,
  };
}

describe("application routes", () => {
  it.each(["/", "/missing", "/missing/deep"])("redirects %s to Posts", async (pathname) => {
    const location = await loadLocation(pathname);
    render(<RouterProvider router={location.router} />);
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

  it("matches channel connection outside the authenticated workspace shell", async () => {
    const location = await loadLocation("/channels/connect?selection_id=ticket-1");
    expect(location.pathname).toBe("/channels/connect");
    expect(location.routeIds).toContain("/channels/connect");
    expect(location.routeIds).not.toContain("/_authenticated");
  });
});
