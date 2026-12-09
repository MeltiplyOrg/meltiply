// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { AppAuthProvider } from "@/components/auth/auth-provider";
import { WorkspaceProvider } from "@/context/workspace.context";
import { authSessionQueryKey } from "@/lib/auth-session";
import { I18nProvider, useI18n, type Language } from "@/lib/i18n";
import { contractSuccessBody } from "@/test/contract-fixtures";
import type { Distribution, Post } from "@/types";
import { usePostDetailSurface } from "./post-detail-surface";
import { toPostRow } from "./post-row";

afterEach(cleanup);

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
});
