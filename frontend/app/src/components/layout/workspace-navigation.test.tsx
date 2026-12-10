// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { writeCookieConsent } from "@meltiply/ui/cookie-consent";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";

import { renderTestRoutes } from "@/test/router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import DashboardLayout from "../../app/(dashboard)/layout";
import { I18nProvider, loadLanguage } from "@/lib/i18n";
import RouteErrorFallback from "@/components/layout/route-error";
import * as frontendTelemetry from "@/lib/frontend-telemetry";

const mocks = vi.hoisted(() => ({
  reportFrontendError: vi.fn(),
  shouldThrow: true,
  setTheme: vi.fn(),
  workspace: {
    user: { id: "u1", email: "owner@example.test", name: "Owner" },
    brandProfiles: [],
    selectedBrandProfile: null,
    selectedBrandProfileId: null,
    workspaceName: null as string | null,
    isLoading: false,
    workspaces: [],
    selectedWorkspaceId: null,
    selectWorkspace: vi.fn(),
    setSelectedBrandProfileId: vi.fn(),
    logout: vi.fn(),
  },
}));

vi.mock("@/app/providers", () => ({
  AppProviders: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/context/workspace.context", () => ({
  WorkspaceProvider: ({ children }: { children: React.ReactNode }) => children,
  useWorkspace: () => mocks.workspace,
}));

vi.mock("@/context/publishing-timezone.context", () => ({
  PublishingTimeZoneProvider: ({ children }: { children: React.ReactNode }) => children,
  usePublishingTimeZone: () => "UTC",
}));

vi.mock("@/lib/theme", () => ({
  useTheme: () => ({ requestedTheme: "light", setTheme: mocks.setTheme }),
}));

vi.mock("@/hooks/use-workspace-sign-out", () => ({
  useWorkspaceSignOut: () => vi.fn(),
}));

vi.mock("@/hooks/use-session-scope", () => ({
  useSessionScope: () => ({
    brandProfileId: null,
    isSignedIn: true,
    workspaceId: null,
  }),
}));

vi.mock("@/lib/queries", () => ({
  useOnboarding: () => ({
    data: { status: "not_applicable" },
    isPending: false,
  }),
}));

function LocationProbe(): React.ReactElement {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="location">{`${location.pathname}${location.searchStr}`}</output>
      <button type="button" onClick={() => void navigate({ href: "/posts?view=calendar" })}>
        Show Posts calendar
      </button>
      <button type="button" onClick={() => void navigate({ href: "/settings?section=security" })}>
        Show security
      </button>
      <button type="button" onClick={() => void navigate({ href: "/analytics-archive" })}>
        Show unknown page
      </button>
    </div>
  );
}

function WorkspaceProbe(): React.ReactElement {
  return (
    <I18nProvider>
      <DashboardLayout>
        <LocationProbe />
      </DashboardLayout>
    </I18nProvider>
  );
}

async function renderWorkspace(entry = "/posts"): Promise<void> {
  const workspacePaths = ["/posts", "/analytics", "/channels", "/queues", "/settings", "$"];
  await renderTestRoutes(
    workspacePaths.map((path) => ({ path, component: WorkspaceProbe })),
    [entry],
  );
}

class TestResizeObserver implements ResizeObserver {
  constructor(_callback: ResizeObserverCallback) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

beforeEach(() => {
  mocks.shouldThrow = true;
  mocks.workspace.workspaceName = null;
  mocks.setTheme.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  document.documentElement.lang = "en";
});

describe("workspace navigation selection", () => {
  it("follows pathname changes and stays truthful on query-only navigation", async () => {
    await renderWorkspace();
    const location = screen.getByTestId("location");
    const posts = screen.getByRole("button", { name: "Posts" });
    expect(posts).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: "Analytics" }));
    await waitFor(() => expect(location).toHaveTextContent("/analytics"));
    expect(screen.getByRole("button", { name: "Analytics" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(posts).not.toHaveAttribute("aria-current");

    fireEvent.click(screen.getByRole("button", { name: "Show Posts calendar" }));
    await waitFor(() => expect(location).toHaveTextContent("/posts?view=calendar"));
    expect(screen.getByRole("button", { name: "Posts" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Analytics" })).not.toHaveAttribute("aria-current");

    const accountMenu = screen.getByRole("button", { name: "Account menu" });
    fireEvent.pointerDown(accountMenu, { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Account settings" }));
    await waitFor(() => expect(location).toHaveTextContent("/settings?section=account"));
    expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Settings");

    fireEvent.click(screen.getByRole("button", { name: "Show security" }));
    await waitFor(() => expect(location).toHaveTextContent("/settings?section=security"));
    expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    fireEvent.click(screen.getByRole("button", { name: "Show unknown page" }));
    await waitFor(() => expect(location).toHaveTextContent("/analytics-archive"));
    expect(screen.getByRole("button", { name: "Posts" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Analytics" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Posts");
  });

  it("shares destinations and theme preferences with the mobile drawer", async () => {
    await renderWorkspace();
    const opener = screen.getByRole("button", { name: "Open navigation menu" });
    opener.focus();
    fireEvent.click(opener);

    const drawer = await screen.findByRole("dialog", {
      name: "Workspace navigation",
    });
    expect(within(drawer).getByRole("button", { name: "Queues" })).toBeVisible();
    expect(within(drawer).getByRole("link", { name: "Help and resources" })).toBeVisible();
    expect(within(drawer).getByRole("button", { name: "Settings" })).toBeVisible();

    fireEvent.click(within(drawer).getByRole("button", { name: "Channels" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/channels"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Channels" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    fireEvent.click(opener);
    const reopened = await screen.findByRole("dialog", {
      name: "Workspace navigation",
    });
    expect(within(reopened).getByRole("button", { name: "Channels" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    const account = within(reopened).getByRole("button", { name: "Account menu" });
    fireEvent.pointerDown(account, { button: 0 });
    const menu = await screen.findByRole("menu", { name: "Account menu" });
    expect(within(menu).getByRole("menuitemradio", { name: "Light" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitemradio", { name: "Dark" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitemradio", { name: "System" })).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Dark" }));
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");

    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it("localizes the fallback workspace name and navigation labels", async () => {
    writeCookieConsent({ functional: true });
    window.localStorage.setItem("meltiply.language", "de");
    await loadLanguage("de");

    await renderWorkspace();

    expect(screen.getByText("Meltiply Arbeitsbereich")).toBeVisible();
    expect(screen.getByRole("button", { name: "Kontomenü" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Einstellungen" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Hilfe und Ressourcen" })).toBeVisible();
  });
});

describe("route error boundaries", () => {
  it("keeps workspace navigation chrome around a child route error and recovers in place", async () => {
    const report = vi.spyOn(frontendTelemetry, "reportFrontendError");

    function WorkspaceErrorProbe(): React.ReactElement {
      return (
        <I18nProvider>
          <DashboardLayout>
            <Outlet />
          </DashboardLayout>
        </I18nProvider>
      );
    }
    function PostsProbe(): React.ReactElement {
      if (mocks.shouldThrow) throw new Error("Posts route failed");
      return <div>Posts route recovered</div>;
    }

    const rootRoute = createRootRoute();
    const shellRoute = createRoute({
      component: WorkspaceErrorProbe,
      getParentRoute: () => rootRoute,
      id: "workspace",
    });
    const postsRoute = createRoute({
      component: PostsProbe,
      errorComponent: RouteErrorFallback,
      getParentRoute: () => shellRoute,
      path: "/posts",
    });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/posts"] }),
      routeTree: rootRoute.addChildren([shellRoute.addChildren([postsRoute])]),
    });
    await act(() => router.load());
    render(<RouterProvider router={router} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("An error has occurred.");
    expect(screen.getByLabelText("Workspace navigation")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Analytics" })).toBeInTheDocument();
    expect(report).toHaveBeenCalledWith(expect.any(Error), "route-error");

    mocks.shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.getByText("Posts route recovered")).toBeInTheDocument());
    expect(screen.getByLabelText("Workspace navigation")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
