// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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

import { I18nProvider } from "@/lib/i18n";
import { renderTestRoutes } from "@/test/router";
import type { OperatorUserDetail, OperatorWorkspaceDetail } from "@/lib/operator-api";

import {
  OperatorHostGate,
  OperatorSearchPage,
  OperatorUserDetailPage,
  OperatorWorkspaceDetailPage,
} from "./operator-console";

const captured = vi.hoisted(() => ({
  auditSearchParams: null as URLSearchParams | null,
  body: null as { reason?: string } | null,
  idempotencyKey: null as string | null,
}));

const workspaceDetail: OperatorWorkspaceDetail = {
  connected_channels: [
    {
      connection_status: "connected",
      handle: "@ada",
      platform: "tiktok",
      platform_user_id: "tt-1",
    },
  ],
  created_at: "2026-01-01T00:00:00.000Z",
  entitlements: {
    limits: { connected_accounts: 5, daily_publishes: 100, storage_bytes: 1073741824 },
    overrides: { connected_accounts: null, daily_publishes: null, storage_bytes: null },
    plan_tier: "pro",
    publishing_frozen: false,
    status: "active",
    subscription_status: "active",
    suspended_at: null,
    suspension_reason: null,
  },
  id: "ws-1",
  members: [
    {
      display_name: "Ada",
      email: "ada@example.com",
      is_installation_owner: true,
      role: "admin",
      status: "active",
      user_id: "user-1",
    },
  ],
  name: "Ada Studio",
  recent_failed_distributions: [
    {
      created_at: "2026-01-03T00:00:00.000Z",
      failure_code: "rate_limited",
      id: "11111111-1111-4111-8111-111111111111",
      platform: "tiktok",
    },
  ],
  slug: "ada-studio",
  updated_at: "2026-01-02T00:00:00.000Z",
  usage: { connected_accounts: 2, daily_publishes_today: 7, storage_bytes: 2048 },
};

const userDetail: OperatorUserDetail = {
  auth_user_id: "auth-1",
  ban_expires: null,
  banned_reason: null,
  created_at: "2026-01-01T00:00:00.000Z",
  display_name: "Ada",
  email: "ada@example.com",
  id: "user-1",
  is_installation_owner: true,
  status: "active",
  suspension_reason: null,
  workspaces: [
    {
      connected_channels: [],
      id: "ws-1",
      name: "Ada Studio",
      plan_tier: "pro",
      publishing_frozen: false,
      recent_failed_distributions: [],
      role: "admin",
      slug: "ada-studio",
      status: "active",
      usage: { connected_accounts: 2, daily_publishes_today: 7, storage_bytes: 2048 },
    },
  ],
};

const server = setupServer(
  http.get("http://localhost:8787/operator/v1/users/search", () =>
    HttpResponse.json({
      has_more: false,
      limit: 50,
      offset: 0,
      users: [
        {
          auth_user_id: "auth-1",
          created_at: "2026-01-01T00:00:00.000Z",
          display_name: "Ada",
          email: "ada@example.com",
          id: "user-1",
          is_installation_owner: true,
          status: "active",
          workspaces: [{ id: "ws-1", name: "Ada Studio", role: "admin", slug: "ada-studio" }],
        },
      ],
    }),
  ),
  http.get("http://localhost:8787/operator/v1/workspaces/search", () =>
    HttpResponse.json({
      has_more: false,
      limit: 50,
      offset: 0,
      workspaces: [
        {
          created_at: "2026-01-01T00:00:00.000Z",
          id: "ws-1",
          member_count: 1,
          name: "Ada Studio",
          plan_tier: "pro",
          slug: "ada-studio",
          status: "active",
        },
      ],
    }),
  ),
  http.get("http://localhost:8787/operator/v1/audit", ({ request }) => {
    captured.auditSearchParams = new URL(request.url).searchParams;
    return HttpResponse.json({
      entries: [
        {
          actor: { email: "ops@meltiply.com", subject: "operator-1" },
          action: "operator.workspace.suspend",
          after_state: { status: "suspended" },
          before_state: null,
          created_at: "2026-01-04T00:00:00.000Z",
          id: "22222222-2222-4222-8222-222222222222",
          reason: "Spam reports confirmed",
          request_id: "req-1",
          target_id: "ws-1",
          target_type: "workspace",
          target_user_id: null,
          target_workspace_id: "ws-1",
        },
      ],
      has_more: false,
      limit: 20,
      offset: 0,
    });
  }),
  http.get("http://localhost:8787/operator/v1/users/:userId", () => HttpResponse.json(userDetail)),
  http.get("http://localhost:8787/operator/v1/workspaces/:workspaceId", () =>
    HttpResponse.json(workspaceDetail),
  ),
  http.post(
    "http://localhost:8787/operator/v1/workspaces/:workspaceId/suspend",
    async ({ request }) => {
      captured.body = (await request.json()) as { reason?: string };
      captured.idempotencyKey = request.headers.get("Idempotency-Key");
      return HttpResponse.json({
        publishing_frozen: false,
        status: "suspended",
        workspace_id: "ws-1",
      });
    },
  ),
  http.post("http://localhost:8787/operator/v1/users/:userId/impersonate", async ({ request }) => {
    captured.body = (await request.json()) as { reason?: string };
    captured.idempotencyKey = request.headers.get("Idempotency-Key");
    return HttpResponse.json({
      auth_user_id: "auth-1",
      email: "ada@example.com",
      expires_at: "2099-01-01T00:00:00.000Z",
      handoff_url: "https://app.meltiply.test/impersonate#token=link-token",
      impersonated_by: "operator-subject-1",
      user_id: "user-1",
    });
  }),
  http.post(
    "http://localhost:8787/__frontend-telemetry",
    () => new HttpResponse(null, { status: 204 }),
  ),
);

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  captured.auditSearchParams = null;
  captured.body = null;
  captured.idempotencyKey = null;
  vi.stubEnv("VITE_OPERATOR_HOSTNAME", "desk.meltiply.com");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  server.resetHandlers();
});

function wrap(element: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>{element}</I18nProvider>
    </QueryClientProvider>
  );
}

describe("OperatorHostGate", () => {
  it("renders nothing on a customer hostname", async () => {
    await renderTestRoutes(
      [
        {
          component: () => (
            <OperatorHostGate hostname="app.meltiply.com">
              <p>operator secret</p>
            </OperatorHostGate>
          ),
          path: "/operator",
        },
      ],
      ["/operator"],
    );
    expect(screen.queryByText("operator secret")).toBeNull();
  });

  it("renders children on the operator hostname", async () => {
    await renderTestRoutes(
      [
        {
          component: () => (
            <OperatorHostGate hostname="desk.meltiply.com">
              <p>operator secret</p>
            </OperatorHostGate>
          ),
          path: "/operator",
        },
      ],
      ["/operator"],
    );
    expect(await screen.findByText("operator secret")).toBeInTheDocument();
  });
});

describe("OperatorSearchPage", () => {
  it("searches users and workspaces and links to details", async () => {
    await renderTestRoutes(
      [
        {
          component: () => wrap(<OperatorSearchPage />),
          path: "/operator",
        },
        {
          component: () => wrap(<p>user detail placeholder</p>),
          path: "/operator/users/$userId",
        },
        {
          component: () => wrap(<p>workspace detail placeholder</p>),
          path: "/operator/workspaces/$workspaceId",
        },
      ],
      ["/operator"],
    );

    fireEvent.change(screen.getByLabelText("Search by email, ID, or social handle."), {
      target: { value: "ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText(/ada@example\.com/)).toBeInTheDocument();
    expect(await screen.findByText(/Ada Studio/)).toBeInTheDocument();
  });
});

describe("OperatorWorkspaceDetailPage", () => {
  it("requires a reason and sends it with an idempotency key on suspend", async () => {
    await renderTestRoutes(
      [
        {
          component: () => wrap(<OperatorWorkspaceDetailPage workspaceId="ws-1" />),
          path: "/operator/workspaces/$workspaceId",
        },
      ],
      ["/operator/workspaces/ws-1"],
    );

    expect(await screen.findByText(/Ada Studio/)).toBeInTheDocument();
    expect(screen.getByText(/rate_limited/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Suspend workspace" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Reason is required.");

    fireEvent.change(screen.getAllByLabelText("Reason (required)")[0], {
      target: { value: "Abuse of the publishing API" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Done"));
    expect(captured.body).toEqual({ reason: "Abuse of the publishing API" });
    expect(captured.idempotencyKey).toBeTruthy();
  });

  it("shows recent audit entries filtered by workspace", async () => {
    await renderTestRoutes(
      [
        {
          component: () => wrap(<OperatorWorkspaceDetailPage workspaceId="ws-1" />),
          path: "/operator/workspaces/$workspaceId",
        },
      ],
      ["/operator/workspaces/ws-1"],
    );

    expect(await screen.findByText(/Spam reports confirmed/)).toBeInTheDocument();
    expect(screen.getByText(/operator\.workspace\.suspend/)).toBeInTheDocument();
    expect(screen.getByText(/ops@meltiply\.com/)).toBeInTheDocument();
    expect(captured.auditSearchParams?.get("workspaceId")).toBe("ws-1");
  });
});

describe("OperatorUserDetailPage", () => {
  it("asks for a reason and then opens the user's view in the same tab", async () => {
    const assign = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, assign },
    });
    await renderTestRoutes(
      [
        {
          component: () => wrap(<OperatorUserDetailPage userId="user-1" />),
          path: "/operator/users/$userId",
        },
      ],
      ["/operator/users/user-1"],
    );

    fireEvent.click(await screen.findByRole("button", { name: "View as user" }));
    fireEvent.change(screen.getByLabelText("Reason (required)"), {
      target: { value: "Ticket 42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://app.meltiply.test/impersonate#token=link-token"),
    );
    expect(captured.body).toEqual({ reason: "Ticket 42" });
    expect(captured.idempotencyKey).toBeTruthy();
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  });

  it("shows recent audit entries filtered by user", async () => {
    await renderTestRoutes(
      [
        {
          component: () => wrap(<OperatorUserDetailPage userId="user-1" />),
          path: "/operator/users/$userId",
        },
      ],
      ["/operator/users/user-1"],
    );

    expect(await screen.findByText(/Spam reports confirmed/)).toBeInTheDocument();
    expect(captured.auditSearchParams?.get("userId")).toBe("user-1");
  });
});
