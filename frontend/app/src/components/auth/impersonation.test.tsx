// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { StrictMode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import ImpersonateRoute from "@/app/impersonate-route";

import { AuthBoundary } from "./auth-boundary";
import { useMeltiplyAuth } from "./auth-provider";

const api = "http://localhost:8787/api";
const assign = vi.fn();
const originalLocation = window.location;
const sent = {
  accepted: new Array<string>(),
  ended: 0,
  signedOut: 0,
};
let impersonatedBy: string | null = null;

const server = setupServer(
  http.get(`${api}/auth/get-session`, () =>
    HttpResponse.json({
      session: {
        expiresAt: "2099-07-18T16:00:00Z",
        id: "session-1",
        impersonatedBy,
        userId: "user-1",
      },
      user: { email: "viewed@example.com", id: "user-1" },
    }),
  ),
  http.post(`${api}/auth/sign-out`, () => {
    sent.signedOut += 1;
    return HttpResponse.json({ success: true });
  }),
  http.post(`${api}/auth/impersonation/accept`, async ({ request }) => {
    const body = (await request.json()) as { token: string };
    sent.accepted.push(body.token);
    return body.token === "used"
      ? HttpResponse.json({ message: "expired" }, { status: 401 })
      : HttpResponse.json({ success: true });
  }),
  http.get(`${api}/v1/impersonation`, () =>
    HttpResponse.json({
      active: true,
      expires_at: "2099-07-18T16:00:00Z",
      impersonated_by: "operator-subject-1",
      return_url: "https://desk.meltiply.test/operator",
    }),
  ),
  http.post(`${api}/v1/impersonation/end`, () => {
    sent.ended += 1;
    return HttpResponse.json({ ended: true });
  }),
);

function openAt(path: string) {
  window.history.replaceState(null, "", path);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, assign },
  });
}

function renderWithClient(children: React.ReactNode) {
  return render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </StrictMode>,
  );
}

function SignOutButton() {
  const { signOut } = useMeltiplyAuth();
  return <button onClick={() => void signOut()}>Sign out</button>;
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
  server.close();
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  assign.mockReset();
  sent.accepted = [];
  sent.ended = 0;
  sent.signedOut = 0;
  impersonatedBy = null;
});

describe("impersonation banner", () => {
  it("names the viewed user and returns the operator to the console on exit", async () => {
    impersonatedBy = "operator-subject-1";
    openAt("/");

    renderWithClient(<AuthBoundary>app</AuthBoundary>);

    expect(await screen.findByText("Viewing as viewed@example.com")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Exit impersonation" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("https://desk.meltiply.test/operator");
    });
    expect(sent.ended).toBe(1);
  });

  it("exits instead of signing out, which the server refuses while impersonating", async () => {
    impersonatedBy = "operator-subject-1";
    openAt("/");

    renderWithClient(
      <AuthBoundary>
        <SignOutButton />
      </AuthBoundary>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent.ended).toBe(1);
    expect(sent.signedOut).toBe(0);
  });

  it("stays out of the way for an ordinary session", async () => {
    openAt("/");

    renderWithClient(<AuthBoundary>app</AuthBoundary>);

    expect(await screen.findByText("app")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Impersonation" })).toBeNull();
  });
});

describe("impersonation link", () => {
  it("sends the single-use token once and reloads into the app", async () => {
    openAt("/impersonate#token=link-token");

    renderWithClient(<ImpersonateRoute />);

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(sent.accepted).toEqual(["link-token"]);
  });

  it("says so when the link no longer works", async () => {
    openAt("/impersonate#token=used");

    renderWithClient(<ImpersonateRoute />);

    expect(await screen.findByRole("alert")).toHaveTextContent("This link has expired");
    expect(assign).not.toHaveBeenCalled();
  });
});
