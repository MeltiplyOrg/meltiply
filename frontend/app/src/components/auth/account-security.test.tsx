// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { authClient } from "@/lib/auth-client";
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("reaches sign-in after canceling authenticator enrollment", async () => {
  vi.spyOn(authClient, "getSession").mockResolvedValue({
    session: { expiresAt: new Date("2099-01-01T00:00:00Z"), id: "session-1", userId: "user-1" },
    user: { email: "owner@example.test", id: "user-1" },
  });
  vi.spyOn(authClient, "manageTwoFactor").mockResolvedValue({
    backupCodes: ["backup-one"],
    totpURI: "otpauth://totp/Meltiply:owner?secret=ABC",
  });
  vi.spyOn(authClient, "signOut").mockResolvedValue();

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
