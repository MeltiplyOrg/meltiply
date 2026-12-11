// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { writeCookieConsent } from "@meltiply/ui/cookie-consent";

import { AppAuthProvider } from "@/components/auth/auth-provider";
import { WorkspaceProvider } from "@/context/workspace.context";
import { I18nProvider } from "@/lib/i18n";

import { DataSettingsSection } from "./data-settings-section";

type JobStatus = "completed" | "failed" | "running";

function job(status: JobStatus) {
  const done = status === "completed";
  return {
    attempt_count: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    id: "job-1",
    last_error_code: status === "failed" ? "media_purge_failed" : null,
    media_deleted_count: 0,
    media_objects_total: 0,
    oauth_accounts_total: 0,
    oauth_failed_count: 0,
    oauth_revoked_count: 0,
    scope: "workspace",
    status,
    steps: {
      database_deleted: done,
      media_purged: done,
      oauth_revoked: true,
      polar_revoked: true,
    },
    updated_at: "2026-01-01T00:00:00.000Z",
    workspace_id: "ws-1",
  };
}

const state = {
  confirmation: null as string | null,
  exportRequests: 0,
  impersonatedBy: null as string | null,
  isInstallationOwner: false,
  outcome: "completed" as JobStatus,
  personal: false,
  role: "admin" as "admin" | "editor",
};

const server = setupServer(
  http.all("http://localhost:8787/api/*", async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/auth/get-session"))
      return HttpResponse.json({
        session: {
          expiresAt: "2099-07-18T16:00:00Z",
          id: "session-1",
          impersonatedBy: state.impersonatedBy,
          userId: "user-1",
        },
        user: { email: "user@example.com", id: "user-1" },
      });
    if (path.endsWith("/users/me/deletion")) {
      if (request.method === "POST") {
        state.confirmation = ((await request.json()) as { confirmation: string }).confirmation;
        return HttpResponse.json(job("running"), { status: 202 });
      }
      return HttpResponse.json(job(state.outcome));
    }
    if (path.endsWith("/users/me"))
      return HttpResponse.json({
        active_organization: {
          id: "ws-1",
          name: "Shared Studio",
          role: state.role,
          slug: "shared",
        },
        avatar_url: null,
        created_at: "2026-01-01T00:00:00.000Z",
        display_name: "User",
        email: "user@example.com",
        id: "user-1",
        is_installation_owner: state.isInstallationOwner,
        updated_at: "2026-01-01T00:00:00.000Z",
      });
    if (path === "/api/v1/workspaces/ws-1/export") {
      state.exportRequests += 1;
      return HttpResponse.json({ truncated: true });
    }
    if (path === "/api/v1/workspaces/ws-1/deletion") {
      if (request.method === "POST") {
        state.confirmation = ((await request.json()) as { confirmation: string }).confirmation;
        return HttpResponse.json(job("running"), { status: 202 });
      }
      return HttpResponse.json(job(state.outcome));
    }
    if (path.endsWith("/brand-profiles")) return HttpResponse.json({ profiles: [] });
    if (path.endsWith("/platforms")) return HttpResponse.json({ accounts: [] });
    if (path.endsWith("/workspaces"))
      return HttpResponse.json({
        workspaces: [
          {
            created_at: "2026-01-01T00:00:00.000Z",
            id: "ws-1",
            is_personal: state.personal,
            name: "Shared Studio",
            role: state.role,
            slug: "shared",
            updated_at: "2026-01-02T00:00:00.000Z",
          },
        ],
      });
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

const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  state.confirmation = null;
  state.exportRequests = 0;
  state.impersonatedBy = null;
  state.isInstallationOwner = false;
  state.outcome = "completed";
  state.personal = false;
  state.role = "admin";
  assign.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, assign, href: originalLocation.href },
  });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  try {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  } catch {
    // jsdom restored the original location when the stub is released.
  }
});

function renderData() {
  writeCookieConsent({ functional: true });
  localStorage.setItem("meltiply.selected-workspace.user-1", "ws-1");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AppAuthProvider>
        <WorkspaceProvider>
          <I18nProvider>
            <DataSettingsSection />
          </I18nProvider>
        </WorkspaceProvider>
      </AppAuthProvider>
    </QueryClientProvider>,
  );
}

async function confirmDeletion(word: string, button: string) {
  const input = await screen.findByLabelText(`Type ${word} to confirm`);
  const submit = screen.getByRole("button", { name: button });
  expect(submit).toBeDisabled();
  fireEvent.change(input, { target: { value: word } });
  fireEvent.click(submit);
}

describe("DataSettingsSection", () => {
  it("downloads the workspace export and reports truncation", async () => {
    renderData();

    fireEvent.click(await screen.findByRole("button", { name: "Download workspace data" }));

    expect(
      await screen.findByText("Some lists were too long to include in full."),
    ).toBeInTheDocument();
    expect(state.exportRequests).toBe(1);
  });

  it("deletes the workspace after the slug is typed and leaves the page", async () => {
    renderData();

    await confirmDeletion("shared", "Delete workspace");

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(state.confirmation).toBe("shared");
  });

  it("offers to confirm again when a deletion stops", async () => {
    state.outcome = "failed";
    renderData();

    await confirmDeletion("shared", "Delete workspace");

    expect(
      await screen.findByText("Deletion stopped. Confirm again to continue."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete workspace" })).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("deletes the account and goes to sign-in", async () => {
    renderData();

    await confirmDeletion("DELETE", "Delete account");

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/sign-in"));
    expect(state.confirmation).toBe("DELETE");
  });

  it("offers only account deletion to a non-admin", async () => {
    state.role = "editor";
    renderData();

    expect(await screen.findByLabelText("Type DELETE to confirm")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download workspace data" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
  });

  it("asks the installation owner to transfer ownership first", async () => {
    state.isInstallationOwner = true;
    renderData();

    expect(
      await screen.findByText("Transfer installation ownership before deleting your account."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
  });

  it("warns that deleting the only personal workspace deletes the account", async () => {
    state.personal = true;
    renderData();

    expect(
      await screen.findByText("This is your only workspace, so your account is deleted too."),
    ).toBeInTheDocument();
  });

  it("does not warn the installation owner, whose account is kept", async () => {
    state.personal = true;
    state.isInstallationOwner = true;
    renderData();

    expect(await screen.findByRole("button", { name: "Delete workspace" })).toBeInTheDocument();
    expect(
      screen.queryByText("This is your only workspace, so your account is deleted too."),
    ).toBeNull();
  });

  it("offers nothing while viewing as another user", async () => {
    state.impersonatedBy = "operator-1";
    renderData();

    expect(
      await screen.findByText("Not available while viewing as another user."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
