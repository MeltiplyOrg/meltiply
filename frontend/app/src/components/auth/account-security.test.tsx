// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw/http";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vite-plus/test";

import { I18nProvider } from "@/lib/i18n";
import { renderTestRoutes } from "@/test/router";

import { AccountSecurity } from "./account-security";
import { AppAuthProvider, RequireAuth } from "./auth-provider";

function SecurityRoute(): React.ReactElement {
  return (
    <I18nProvider>
      <AppAuthProvider>
        <RequireAuth>
          <AccountSecurity />
        </RequireAuth>
      </AppAuthProvider>
    </I18nProvider>
  );
}

const server = setupServer(
  http.get("*/api/auth/get-session", () =>
    HttpResponse.json({
      session: { expiresAt: "2099-01-01T00:00:00.000Z", id: "session-1", userId: "user-1" },
      user: { email: "owner@example.test", id: "user-1" },
    }),
  ),
  http.post("*/api/auth/two-factor/enable", () =>
    HttpResponse.json({
      backupCodes: ["backup-one"],
      totpURI: "otpauth://totp/Meltiply:owner?secret=ABC",
    }),
  ),
  http.post("*/api/auth/two-factor/disable", () => HttpResponse.json({})),
  http.post("*/api/auth/sign-out", () => HttpResponse.json({})),
);

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

it("reaches sign-in after canceling authenticator enrollment", async () => {
  const { router } = await renderTestRoutes(
    [
      { component: SecurityRoute, path: "/settings" },
      { component: () => <div>sign-in route</div>, path: "/sign-in" },
    ],
    ["/settings?section=security"],
  );

  await waitFor(() => expect(screen.getByLabelText("Current password")).toBeVisible());
  fireEvent.change(screen.getByLabelText("Current password"), {
    target: { value: "current-pass" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Set up authenticator" }));
  await waitFor(() => expect(screen.getByLabelText("Authenticator setup key")).toBeVisible());

  fireEvent.click(screen.getByRole("button", { name: "Cancel enrollment" }));

  await waitFor(() => expect(screen.getByText("sign-in route")).toBeVisible());
  expect(router.state.location.pathname).toBe("/sign-in");
});
