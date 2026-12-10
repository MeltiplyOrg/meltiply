// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { TestMemoryRouter } from "@/test/router";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { writeCookieConsent } from "@meltiply/ui/cookie-consent";

import { authSessionRefreshedEvent } from "@/lib/runtime-events";
import { authSessionQueryKey } from "@/lib/auth-session";
import { authClient } from "@/lib/auth-client";

import { AppAuthProvider, RequireAuth, useMeltiplyAuth } from "./auth-provider";

vi.mock("@/components/layout/runtime-status", () => ({ RuntimeStatus: () => null }));

function SessionConsumer({ name }: { name: string }) {
  const { isSignedIn, user, workspaceId } = useMeltiplyAuth();
  return (
    <output aria-label={name}>
      {isSignedIn ? `${user?.email}:${workspaceId ?? "personal"}` : "signed-out"}
    </output>
  );
}

function WorkspaceSelector() {
  const { setWorkspaceId } = useMeltiplyAuth();
  return <button onClick={() => setWorkspaceId("ws-1")}>select-workspace</button>;
}

function CacheReadProbe({
  queryClient,
  reads,
}: {
  queryClient: QueryClient;
  reads: Array<{ cached: boolean; userId: string | null; workspaceId: string | null }>;
}) {
  const { user, workspaceId } = useMeltiplyAuth();
  reads.push({
    cached: queryClient.getQueryData(["posts"]) !== undefined,
    userId: user?.id ?? null,
    workspaceId,
  });
  return null;
}

function SignOutButton() {
  const { signOut } = useMeltiplyAuth();
  return <button onClick={() => void signOut()}>sign-out</button>;
}

function renderConsumers() {
  return render(
    <AppAuthProvider>
      <SessionConsumer name="primary" />
      <SessionConsumer name="secondary" />
      <SessionConsumer name="tertiary" />
    </AppAuthProvider>,
  );
}

const futureSessionExpiry = new Date("2099-07-18T16:00:00Z");

const sessionUserState = { email: "user@example.com", id: "user-1" };

const sessionServer = setupServer(
  http.get("http://localhost:8787/api/auth/get-session", () =>
    HttpResponse.json({
      session: {
        expiresAt: futureSessionExpiry.toISOString(),
        id: "session-1",
        userId: sessionUserState.id,
      },
      user: { email: sessionUserState.email, id: sessionUserState.id },
    }),
  ),
);

beforeAll(() => {
  sessionServer.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
  sessionServer.close();
});

function mockGetSession(email = "user@example.com", userId = "user-1") {
  return vi.spyOn(authClient, "getSession").mockResolvedValue({
    session: { expiresAt: futureSessionExpiry, id: "session-1", userId },
    user: { email, id: userId },
  });
}

function mockGetSessionSequence(entries: Array<{ email: string; userId: string }>) {
  const mock = vi.spyOn(authClient, "getSession");
  entries.forEach(({ email, userId }, index) => {
    mock.mockResolvedValueOnce({
      session: { expiresAt: futureSessionExpiry, id: `session-${index + 1}`, userId },
      user: { email, id: userId },
    });
  });
  return mock;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  sessionUserState.email = "user@example.com";
  sessionUserState.id = "user-1";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Better Auth JWT session lifecycle", () => {
  it("resolves one session for every mounted consumer", async () => {
    const getSessionMock = mockGetSession("user@example.com");

    renderConsumers();

    await waitFor(() => {
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal");
      expect(screen.getByLabelText("secondary")).toHaveTextContent("user@example.com:personal");
      expect(screen.getByLabelText("tertiary")).toHaveTextContent("user@example.com:personal");
    });
    expect(getSessionMock).toHaveBeenCalledOnce();
  });

  it("refreshes the session JWT on visibility event", async () => {
    const getSessionMock = mockGetSessionSequence([
      { email: "first@example.com", userId: "user-1" },
      { email: "second@example.com", userId: "user-1" },
    ]);

    renderConsumers();
    await waitFor(() => expect(screen.getAllByText(/first@example\.com/)).toHaveLength(3));

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));

    await waitFor(() => expect(screen.getAllByText(/second@example\.com/)).toHaveLength(3));
    expect(getSessionMock).toHaveBeenCalledTimes(2);
  });

  it("shares scheduled and explicit JWT refreshes with every consumer", async () => {
    vi.useFakeTimers();
    const getSessionMock = mockGetSession("user@example.com");

    renderConsumers();
    await act(async () => undefined);
    expect(getSessionMock).toHaveBeenCalledOnce();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    });
    expect(getSessionMock).toHaveBeenCalledTimes(2);

    act(() => {
      window.dispatchEvent(new CustomEvent(authSessionRefreshedEvent));
    });
    await act(async () => undefined);
    expect(getSessionMock).toHaveBeenCalledTimes(3);
  });

  it("scopes workspace selection per request and resets it when the session user changes", async () => {
    const getSessionMock = vi
      .spyOn(authClient, "getSession")
      .mockResolvedValueOnce({
        session: { expiresAt: futureSessionExpiry, id: "session-1", userId: "user-1" },
        user: { email: "first@example.com", id: "user-1" },
      })
      .mockResolvedValueOnce({
        session: { expiresAt: futureSessionExpiry, id: "session-2", userId: "user-2" },
        user: { email: "other@example.com", id: "user-2" },
      });

    render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
        <WorkspaceSelector />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:personal"),
    );

    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:ws-1"),
    );

    await act(async () => {
      window.dispatchEvent(new CustomEvent(authSessionRefreshedEvent));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("other@example.com:personal"),
    );
    expect(getSessionMock).toHaveBeenCalledTimes(2);
  });

  it("restores the selected workspace for the same user after a reload", async () => {
    writeCookieConsent({ functional: true });
    const first = render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
        <WorkspaceSelector />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );
    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:ws-1"),
    );
    first.unmount();

    render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:ws-1"),
    );
  });

  it("does not restore another user's selected workspace", async () => {
    writeCookieConsent({ functional: true });
    sessionUserState.email = "first@example.com";

    const first = render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
        <WorkspaceSelector />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:personal"),
    );
    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:ws-1"),
    );
    first.unmount();

    sessionUserState.email = "other@example.com";
    sessionUserState.id = "user-2";
    render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("other@example.com:personal"),
    );
  });

  it("does not persist or restore the selected workspace without functional consent", async () => {
    writeCookieConsent({ functional: false });
    const first = render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
        <WorkspaceSelector />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );
    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:ws-1"),
    );
    expect(localStorage.getItem("meltiply.selected-workspace.user-1")).toBeNull();
    first.unmount();

    localStorage.setItem("meltiply.selected-workspace.user-1", "ws-1");
    render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );
  });

  it("clears cached private queries when the workspace scope changes", async () => {
    mockGetSession("user@example.com");
    const queryClient = new QueryClient();
    queryClient.setQueryData(["posts"], { cached: true });

    render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <WorkspaceSelector />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );

    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() => expect(queryClient.getQueryData(["posts"])).toBeUndefined());
  });

  it("clears private cache before the first render after a visibility user switch", async () => {
    mockGetSessionSequence([
      { email: "first@example.com", userId: "user-1" },
      { email: "second@example.com", userId: "user-2" },
    ]);
    const queryClient = new QueryClient();
    const reads: Array<{ cached: boolean; userId: string | null; workspaceId: string | null }> = [];

    render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <CacheReadProbe queryClient={queryClient} reads={reads} />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:personal"),
    );
    queryClient.setQueryData(["posts"], { cached: true });

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("second@example.com:personal"),
    );

    const firstUserTwoRead = reads.find((read) => read.userId === "user-2");
    expect(firstUserTwoRead).toMatchObject({ cached: false, workspaceId: null });
    expect(queryClient.getQueryData(["posts"])).toBeUndefined();
    expect(queryClient.getQueryData(authSessionQueryKey)).toMatchObject({
      user: { id: "user-2" },
    });
  });

  it("clears private cache before a fresh provider's first render after a principal switch", async () => {
    mockGetSession("first@example.com", "user-1");
    const queryClient = new QueryClient();
    const reads: Array<{ cached: boolean; userId: string | null; workspaceId: string | null }> = [];
    const first = render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <CacheReadProbe queryClient={queryClient} reads={reads} />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("first@example.com:personal"),
    );
    queryClient.setQueryData(["posts"], { owner: "user-1" });
    queryClient.setQueryData(["current-user"], { id: "user-1" });
    first.unmount();

    queryClient.setQueryData(authSessionQueryKey, {
      session: { expiresAt: futureSessionExpiry, id: "session-2", userId: "user-2" },
      user: { email: "second@example.com", id: "user-2" },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <CacheReadProbe queryClient={queryClient} reads={reads} />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("second@example.com:personal"),
    );

    const firstUserTwoRead = reads.find((read) => read.userId === "user-2");
    expect(firstUserTwoRead).toMatchObject({ cached: false, workspaceId: null });
    expect(queryClient.getQueryData(["posts"])).toBeUndefined();
    expect(queryClient.getQueryData(["current-user"])).toBeUndefined();
    expect(queryClient.getQueryData(authSessionQueryKey)).toMatchObject({
      user: { id: "user-2" },
    });
  });

  it("clears private cache before the first render after a workspace switch", async () => {
    mockGetSession("user@example.com");
    const queryClient = new QueryClient();
    const reads: Array<{ cached: boolean; userId: string | null; workspaceId: string | null }> = [];

    render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <WorkspaceSelector />
          <CacheReadProbe queryClient={queryClient} reads={reads} />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );
    queryClient.setQueryData(["posts"], { cached: true });

    act(() => {
      screen.getByText("select-workspace").click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:ws-1"),
    );

    const firstWorkspaceRead = reads.find(
      (read) => read.userId === "user-1" && read.workspaceId === "ws-1",
    );
    expect(firstWorkspaceRead).toMatchObject({ cached: false });
    expect(queryClient.getQueryData(["posts"])).toBeUndefined();
    expect(queryClient.getQueryData(authSessionQueryKey)).toMatchObject({
      user: { id: "user-1" },
    });
  });

  it("clears cached private queries on sign-out", async () => {
    mockGetSession("user@example.com");
    vi.spyOn(authClient, "signOut").mockResolvedValue();
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <AppAuthProvider>
          <SessionConsumer name="primary" />
          <SignOutButton />
        </AppAuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );
    queryClient.setQueryData(["posts"], { cached: true });

    await act(async () => {
      screen.getByText("sign-out").click();
    });
    await waitFor(() => expect(queryClient.getQueryData(["posts"])).toBeUndefined());
  });

  it("ignores a session read that resolves after sign-out", async () => {
    const session = {
      session: { expiresAt: futureSessionExpiry, id: "session-1", userId: "user-1" },
      user: { email: "user@example.com", id: "user-1" },
    };
    const staleRead = Promise.withResolvers<typeof session>();
    vi.spyOn(authClient, "getSession")
      .mockResolvedValueOnce(session)
      .mockReturnValueOnce(staleRead.promise);
    vi.spyOn(authClient, "signOut").mockResolvedValue();

    render(
      <AppAuthProvider>
        <SessionConsumer name="primary" />
        <SignOutButton />
      </AppAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("primary")).toHaveTextContent("user@example.com:personal"),
    );

    await act(async () => {
      window.dispatchEvent(new CustomEvent(authSessionRefreshedEvent));
    });
    await act(async () => {
      screen.getByText("sign-out").click();
    });
    await waitFor(() => expect(screen.getByLabelText("primary")).toHaveTextContent("signed-out"));

    await act(async () => {
      staleRead.resolve(session);
    });
    expect(screen.getByLabelText("primary")).toHaveTextContent("signed-out");
  });

  it("RequireAuth renders children when signed in", async () => {
    mockGetSession("user@example.com");

    render(
      <TestMemoryRouter>
        <AppAuthProvider>
          <RequireAuth>
            <div>protected content</div>
          </RequireAuth>
        </AppAuthProvider>
      </TestMemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("protected content")).toBeInTheDocument();
    });
  });
});
