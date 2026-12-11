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
import type { WorkspaceEntitlements } from "@/types";

import { BillingSettingsSection } from "./billing-settings-section";

function entitlements(overrides: Partial<WorkspaceEntitlements> = {}): WorkspaceEntitlements {
  return {
    billing: {
      cancel_at_period_end: false,
      configured: true,
      current_period_end: "2026-02-01T00:00:00.000Z",
      current_period_start: "2026-01-01T00:00:00.000Z",
      polar_customer_id: "cus-1",
      polar_subscription_id: "sub-1",
    },
    deployment_mode: "cloud",
    limits: { connected_accounts: 10, daily_publishes: 100, storage_bytes: 5368709120 },
    overrides: { connected_accounts: null, daily_publishes: null, storage_bytes: null },
    plan_tier: "free",
    publishing_frozen: false,
    status: "active",
    subscription_status: "none",
    suspended_at: null,
    suspension_reason: null,
    usage: { connected_accounts: 2, daily_publishes_today: 7, storage_bytes: 2048 },
    workspace_id: "ws-1",
    ...overrides,
  };
}

const state = {
  checkoutBody: null as { plan_tier?: string } | null,
  checkoutKey: null as string | null,
  entitlements: entitlements(),
  entitlementsRequests: 0,
  portalKey: null as string | null,
  role: "admin" as "admin" | "editor",
};

const server = setupServer(
  http.all("http://localhost:8787/api/*", async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/auth/get-session"))
      return HttpResponse.json({
        session: { expiresAt: "2099-07-18T16:00:00Z", id: "session-1", userId: "user-1" },
        user: { email: "user@example.com", id: "user-1" },
      });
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
        is_installation_owner: false,
        updated_at: "2026-01-01T00:00:00.000Z",
      });
    if (path === "/api/v1/workspaces/ws-1/entitlements" && request.method === "GET") {
      state.entitlementsRequests += 1;
      return HttpResponse.json(state.entitlements);
    }
    if (path === "/api/v1/workspaces/ws-1/billing/checkout" && request.method === "POST") {
      state.checkoutBody = (await request.json()) as { plan_tier?: string };
      state.checkoutKey = request.headers.get("Idempotency-Key");
      return HttpResponse.json(
        { checkout_url: "https://checkout.example.test/pro", expires_at: null },
        { status: 201 },
      );
    }
    if (path === "/api/v1/workspaces/ws-1/billing/portal" && request.method === "POST") {
      state.portalKey = request.headers.get("Idempotency-Key");
      return HttpResponse.json(
        { customer_portal_url: "https://portal.example.test/main", expires_at: null },
        { status: 201 },
      );
    }
    if (path.endsWith("/brand-profiles")) return HttpResponse.json({ profiles: [] });
    if (path.endsWith("/platforms")) return HttpResponse.json({ accounts: [] });
    if (path.endsWith("/workspaces"))
      return HttpResponse.json({
        workspaces: [
          {
            created_at: "2026-01-01T00:00:00.000Z",
            id: "ws-1",
            is_personal: false,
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
  state.checkoutBody = null;
  state.checkoutKey = null;
  state.entitlements = entitlements();
  state.entitlementsRequests = 0;
  state.portalKey = null;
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

function renderBilling() {
  writeCookieConsent({ functional: true });
  localStorage.setItem("meltiply.selected-workspace.user-1", "ws-1");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AppAuthProvider>
        <WorkspaceProvider>
          <I18nProvider>
            <BillingSettingsSection />
          </I18nProvider>
        </WorkspaceProvider>
      </AppAuthProvider>
    </QueryClientProvider>,
  );
}

describe("BillingSettingsSection", () => {
  it("renders nothing when billing is not configured (selfhost)", async () => {
    state.entitlements = entitlements({
      billing: {
        cancel_at_period_end: false,
        configured: false,
        current_period_end: null,
        current_period_start: null,
        polar_customer_id: null,
        polar_subscription_id: null,
      },
      deployment_mode: "selfhost",
    });
    renderBilling();

    await waitFor(() => expect(state.entitlementsRequests).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.queryByRole("heading", { name: "Billing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upgrade to Pro" })).toBeNull();
  });

  it("shows plan and usage and starts Pro checkout for an admin", async () => {
    renderBilling();

    expect(await screen.findByText("free")).toBeInTheDocument();
    expect(screen.getByText("2 / 10")).toBeInTheDocument();
    expect(screen.getByText("7 / 100")).toBeInTheDocument();
    expect(screen.queryByText(/[$€£]/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.example.test/pro"));
    expect(state.checkoutBody).toEqual({ plan_tier: "pro" });
    expect(state.checkoutKey).toBeTruthy();
  });

  it("opens the customer portal when a Polar customer exists", async () => {
    renderBilling();

    fireEvent.click(await screen.findByRole("button", { name: "Manage subscription" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://portal.example.test/main"));
    expect(state.portalKey).toBeTruthy();
  });

  it("hides upgrade actions from non-admins", async () => {
    state.role = "editor";
    renderBilling();

    expect(
      await screen.findByText("Only workspace admins can change the plan."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upgrade to Pro" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage subscription" })).toBeNull();
  });

  it("does not offer upgrades at or above the current tier", async () => {
    state.entitlements = entitlements({ plan_tier: "team" });
    renderBilling();

    expect(await screen.findByText("team")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upgrade to Pro" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upgrade to Team" })).toBeNull();
    expect(screen.getByRole("button", { name: "Manage subscription" })).toBeInTheDocument();
  });
});
