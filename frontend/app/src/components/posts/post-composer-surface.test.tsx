// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { I18nProvider } from "@/lib/i18n";
import { usePostComposerSurface } from "./post-composer-surface";

afterEach(cleanup);

function Surface() {
  return usePostComposerSurface({ open: true, sessionKey: 1, onClose: () => {} }).body;
}

describe("Post composer loading", () => {
  it("announces once with an inaccessible sample while the composer chunk loads", () => {
    const { container } = render(
      <I18nProvider>
        <Surface />
      </I18nProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading posts…");
    expect(container.querySelectorAll("[data-measured-skeleton]")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
