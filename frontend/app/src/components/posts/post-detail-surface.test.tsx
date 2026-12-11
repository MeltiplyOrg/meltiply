// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { setupServer } from "msw/node";
import { useLayoutEffect } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { Toaster } from "@meltiply/ui/sileo";
import { AppAuthProvider } from "@/components/auth/auth-provider";
import { WorkspaceProvider } from "@/context/workspace.context";
import { authSessionQueryKey } from "@/lib/auth-session";
import { I18nProvider, useI18n, type Language } from "@/lib/i18n";
import { contractSuccessBody } from "@/test/contract-fixtures";
import type { Distribution, Post } from "@/types";
import { usePostDetailSurface } from "./post-detail-surface";
import { toPostRow } from "./post-row";

const server = setupServer(
  http.all("http://localhost:8787/api/*", ({ request }) => {
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/users/me")) {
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
    }
    if (pathname.endsWith("/brand-profiles")) return HttpResponse.json({ profiles: [] });
    if (pathname.endsWith("/platforms")) return HttpResponse.json({ accounts: [] });
    if (pathname.endsWith("/posts")) return HttpResponse.json({ has_more: false, posts: [] });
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

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

const basePost = contractSuccessBody<Post>("getPost");
const baseDistribution = contractSuccessBody<Distribution>("getDistribution");
const rejectedMessage = "The provider rejected this request.";

function failedRow(code: string, retryable = false) {
  return toPostRow(
    {
      ...basePost,
      attachments: [],
      distributions: [
        {
          ...baseDistribution,
          failure: {
            code,
            last_occurred_at: "2026-07-19T00:00:00Z",
            message: rejectedMessage,
            retryable,
          },
          platform: "tiktok",
          platform_url: null,
          publication: null,
          status: "failed",
        },
      ],
      queue_membership: null,
      status: "active",
      targets: [],
    },
    new Map(),
  );
}

function scheduledRow() {
  return toPostRow(
    {
      ...basePost,
      attachments: [],
      distributions: [
        {
          ...baseDistribution,
          failure: null,
          platform: "tiktok",
          platform_url: null,
          publication: null,
          scheduled_at: "2026-07-20T10:00:00Z",
          status: "scheduled",
        },
      ],
      queue_membership: null,
      status: "active",
      targets: [],
    },
    new Map(),
  );
}

function Detail({ row, language }: { row: ReturnType<typeof failedRow>; language: Language }) {
  const { language: active, setLanguage } = useI18n();
  useLayoutEffect(() => setLanguage(language), [language, setLanguage]);
  const surface = usePostDetailSurface({
    post: row,
    canMutate: true,
    canDelete: false,
    onClose: () => {},
  });
  return active === language ? surface?.body : null;
}

function renderDetail(row: ReturnType<typeof failedRow>, language: Language = "en") {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authSessionQueryKey, null);
  render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <AppAuthProvider>
          <WorkspaceProvider>
            <Detail row={row} language={language} />
            <Toaster />
          </WorkspaceProvider>
        </AppAuthProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const unaudited = "tiktok_unaudited_client_can_only_post_to_private_accounts";

describe("Post detail publication failures", () => {
  it("tells how to get past TikTok's unaudited app restriction", () => {
    renderDetail(failedRow(unaudited));

    expect(screen.getByText(/TikTok has not audited this app yet/)).toHaveTextContent(
      "Direct Post works only if the TikTok account is private and Privacy Level is “Private (Self Only)”.",
    );
    expect(screen.queryByText(rejectedMessage)).not.toBeInTheDocument();
  });

  it("gives that guidance in the active language", async () => {
    renderDetail(failedRow(unaudited), "de");

    expect(await screen.findByText(/TikTok hat diese App noch nicht geprüft/)).toBeInTheDocument();
  });

  it("keeps the provider message for any other failure", () => {
    renderDetail(failedRow("tiktok_url_ownership_unverified"));

    expect(screen.getByText(rejectedMessage)).toBeInTheDocument();
  });

  it("offers Retry for a retryable failure", () => {
    renderDetail(failedRow("tiktok_rate_limit_exceeded", true));

    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("offers no Retry the server would refuse", () => {
    renderDetail(failedRow(unaudited));

    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("shows the daily publish limit when retrying fails", async () => {
    server.use(
      http.post("http://localhost:8787/api/v1/distributions/:distribution_id/retry", () =>
        HttpResponse.json(
          {
            error: {
              code: "daily_publish_limit_reached",
              message: "Daily publish limit reached (9/10). Try again tomorrow.",
              request_id: "req_test",
              retryable: false,
              details: [
                {
                  code: "daily_publish_limit_reached",
                  actual: 10,
                  limit: 10,
                  message:
                    "This workspace can publish at most 10 times per day on the current plan.",
                },
              ],
            },
          },
          { status: 429 },
        ),
      ),
    );
    renderDetail(failedRow("tiktok_rate_limit_exceeded", true));

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Could not retry this post")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Daily publish limit reached. This workspace can publish at most 10 times per day on the current plan. Try again tomorrow.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("We could not complete that request. Try again in a moment."),
    ).not.toBeInTheDocument();
  });

  it("shows publishing frozen when rescheduling fails", async () => {
    server.use(
      http.patch("http://localhost:8787/api/v1/distributions/:distribution_id", () =>
        HttpResponse.json(
          {
            error: {
              code: "publishing_frozen",
              message: "Publishing is frozen for this workspace.",
              request_id: "req_test",
              retryable: false,
              details: [
                { code: "publishing_frozen", message: "Publishing is frozen for this workspace." },
              ],
            },
          },
          { status: 403 },
        ),
      ),
    );
    renderDetail(scheduledRow());

    fireEvent.click(screen.getByRole("button", { name: "Reschedule" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));

    expect(await screen.findByText("Could not reschedule this post")).toBeInTheDocument();
    expect(screen.getByText("Publishing is frozen for this workspace.")).toBeInTheDocument();
    expect(
      screen.queryByText("We could not complete that request. Try again in a moment."),
    ).not.toBeInTheDocument();
  });
});
