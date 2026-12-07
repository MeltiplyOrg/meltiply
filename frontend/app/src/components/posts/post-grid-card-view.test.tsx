// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { I18nProvider } from "@/lib/i18n";
import { PostGridCardView, type PostGridCardViewProps } from "./post-grid-card-view";

afterEach(cleanup);

const props: PostGridCardViewProps = {
  posts: [],
  isLoading: true,
  gridColumnClass: "grid-cols-1",
  page: 1,
  footer: null,
  brandProfiles: [],
  canMutate: true,
  canDelete: () => true,
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  canCreate: true,
  onCreatePost: vi.fn(),
  onViewDetails: vi.fn(),
  selectedIds: new Set(),
  onToggleSelection: vi.fn(),
  onSetSelection: vi.fn(),
};

describe("PostGridCardView loading", () => {
  it("announces once with an inaccessible sample, then drops it", async () => {
    const view = render(
      <I18nProvider>
        <PostGridCardView {...props} />
      </I18nProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading posts…");
    expect(view.container.querySelectorAll("[data-measured-skeleton]")).toHaveLength(1);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    const result = await axe.run(view.container, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations).toEqual([]);

    view.rerender(
      <I18nProvider>
        <PostGridCardView {...props} isLoading={false} />
      </I18nProvider>,
    );
    expect(view.container.querySelector("[data-measured-skeleton]")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("No posts match filters")).toBeInTheDocument();
  });
});
