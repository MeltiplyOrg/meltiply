// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { writeCookieConsent } from "@meltiply/ui/cookie-consent";

import { WorkspaceBootSkeleton } from "@/components/layout/workspace-boot-skeleton";

import { I18nProvider, loadLanguage, useI18n } from "./i18n";

const storageKey = "meltiply.language";

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider>{children}</I18nProvider>;
}

beforeEach(() => {
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  document.cookie = "meltiply-theme=; Path=/; Max-Age=0";
  window.localStorage.clear();
  writeCookieConsent({ functional: true });
});

afterEach(() => {
  window.localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
  document.cookie = "meltiply-theme=; Path=/; Max-Age=0";
  document.documentElement.lang = "en";
});

describe("I18nProvider language switching", () => {
  it("stays on the latest language when an earlier switch resolves late", async () => {
    await loadLanguage("de");
    const { result } = renderHook(useI18n, { wrapper });

    act(() => {
      result.current.setLanguage("fr");
      result.current.setLanguage("de");
    });
    expect(result.current.language).toBe("de");

    await act(async () => {
      await loadLanguage("fr");
    });

    expect(result.current.language).toBe("de");
    expect(window.localStorage.getItem(storageKey)).toBe("de");
  });

  it("shows the boot skeleton while the stored locale is loading", async () => {
    window.localStorage.setItem(storageKey, "es");

    render(
      <I18nProvider loadingFallback={<WorkspaceBootSkeleton />}>
        <span>contenido</span>
      </I18nProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading Meltiply…");
    expect(screen.queryByText("contenido")).toBeNull();

    await act(async () => {
      await loadLanguage("es");
    });

    expect(await screen.findByText("contenido")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
