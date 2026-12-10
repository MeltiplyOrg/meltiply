// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { AppAuthProvider, useMeltiplyAuth } from "@/components/auth/auth-provider";
import type { MyWorkspace } from "@/types";

import { useWorkspace, WorkspaceProvider } from "./workspace.context";

const state = { workspaces: [] as MyWorkspace[] };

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
    if (pathname.endsWith("/brand-profiles")) return HttpResponse.json({ profiles: [] });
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

function renderWorkspace() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <AppAuthProvider>
        <WorkspaceProvider>
          <WorkspaceProbe />
        </WorkspaceProvider>
      </AppAuthProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  server.resetHandlers();
  state.workspaces = [];
});

describe("WorkspaceProvider selected workspace", () => {
  it("keeps a saved workspace that is still in the member list", async () => {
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
});
