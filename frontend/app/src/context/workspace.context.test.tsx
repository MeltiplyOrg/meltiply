// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { writeCookieConsent } from "@meltiply/ui/cookie-consent";

import { AppAuthProvider, useMeltiplyAuth } from "@/components/auth/auth-provider";
import { useComposerIdentity } from "@/components/composer/use-composer-identity";
import type { BrandProfile, MyWorkspace } from "@/types";

import { useWorkspace, WorkspaceProvider } from "./workspace.context";

const state = { brandProfiles: [] as BrandProfile[], workspaces: [] as MyWorkspace[] };

const server = setupServer(
  http.all("http://localhost:8787/api/*", ({ request }) => {
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/auth/get-session"))
      return HttpResponse.json({
        session: { expiresAt: "2099-07-18T16:00:00Z", id: "session-1", userId: "user-1" },
        user: { email: "user@example.com", id: "user-1" },
      });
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
    if (pathname.endsWith("/brand-profiles"))
      return HttpResponse.json({ profiles: state.brandProfiles });
    if (pathname.endsWith("/platforms")) return HttpResponse.json({ accounts: [] });
    if (pathname.endsWith("/workspaces"))
      return HttpResponse.json({ workspaces: state.workspaces });
    return HttpResponse.json({});
  }),
  http.post("/__frontend-telemetry", () => new HttpResponse(null, { status: 204 })),
);

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
  server.close();
});

function WorkspaceProbe() {
  const { selectedWorkspaceId, workspaces } = useWorkspace();
  const { workspaceId } = useMeltiplyAuth();
  return (
    <output aria-label="selection">
      {workspaceId ?? selectedWorkspaceId ?? "default"}:{workspaces.map((w) => w.id).join(",")}
    </output>
  );
}

function ComposerIdentityProbe() {
  const identity = useComposerIdentity(undefined);
  const { setWorkspaceId } = useMeltiplyAuth();
  return (
    <>
      <output aria-label="composer-identity">
        {identity.composerIdentity}:{identity.ownerProfileId ?? "none"}
      </output>
      <button onClick={() => setWorkspaceId("ws-b")}>switch-to-b</button>
    </>
  );
}

function renderWorkspace(children: React.ReactNode = <WorkspaceProbe />) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <AppAuthProvider>
        <WorkspaceProvider>{children}</WorkspaceProvider>
      </AppAuthProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  server.resetHandlers();
  state.brandProfiles = [];
  state.workspaces = [];
});

describe("WorkspaceProvider selected workspace", () => {
  it("keeps a saved workspace that is still in the member list", async () => {
    writeCookieConsent({ functional: true });
    state.workspaces = [
      {
        id: "ws-team",
        name: "Shared Studio",
        slug: "shared-studio",
        role: "editor",
        is_personal: false,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      },
    ];
    localStorage.setItem("meltiply.selected-workspace.user-1", "ws-team");

    renderWorkspace();

    await waitFor(() =>
      expect(screen.getByLabelText("selection")).toHaveTextContent("ws-team:ws-team"),
    );
    expect(localStorage.getItem("meltiply.selected-workspace.user-1")).toBe("ws-team");
  });

  it("falls back to the default when the saved workspace is no longer allowed", async () => {
    writeCookieConsent({ functional: true });
    state.workspaces = [
      {
        id: "ws-personal",
        name: "Ada's Studio",
        slug: "workspace-ada",
        role: "admin",
        is_personal: true,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
    ];
    localStorage.setItem("meltiply.selected-workspace.user-1", "ws-removed");

    renderWorkspace();

    await waitFor(() =>
      expect(localStorage.getItem("meltiply.selected-workspace.user-1")).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("selection")).toHaveTextContent("default:ws-personal"),
    );
  });

  it("repicks the composer owner profile when the selected workspace changes", async () => {
    writeCookieConsent({ functional: true });
    const profile = (id: string): BrandProfile => ({
      color: "#b91c1c",
      created_at: "2026-01-01T00:00:00.000Z",
      deleted_at: null,
      description: null,
      id,
      name: id,
      org_id: "org-1",
      purge_at: null,
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    state.brandProfiles = [profile("profile-a")];
    state.workspaces = [
      {
        id: "ws-b",
        name: "Beta Studio",
        slug: "beta-studio",
        role: "editor",
        is_personal: false,
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      },
    ];

    renderWorkspace(<ComposerIdentityProbe />);

    await waitFor(() =>
      expect(screen.getByLabelText("composer-identity")).toHaveTextContent(
        "personal::profile-a::new:profile-a",
      ),
    );

    state.brandProfiles = [profile("profile-b")];
    fireEvent.click(screen.getByText("switch-to-b"));

    await waitFor(() =>
      expect(screen.getByLabelText("composer-identity")).toHaveTextContent(
        "ws-b::profile-b::new:profile-b",
      ),
    );
  });
});
