// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { Language } from "@/lib/i18n";
import { orEnglish, useCalendarLocale } from "./use-calendar-locale";

afterEach(cleanup);

describe("useCalendarLocale", () => {
  it.each<[Language, string]>([
    ["de", "de"],
    ["es", "es"],
    ["fr", "fr"],
    ["it", "it"],
    ["pt-BR", "pt-BR"],
    ["vi", "vi"],
    ["zh", "zh-CN"],
  ])("loads the %s calendar on demand", async (language, code) => {
    const { result } = renderHook(() => useCalendarLocale(language));
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current?.code).toBe(code));
  });

  it("has English without waiting and never shows the previous language", async () => {
    const { result, rerender } = renderHook((language: Language) => useCalendarLocale(language), {
      initialProps: "en",
    });
    expect(result.current?.code).toBe("en-US");
    rerender("de");
    await waitFor(() => expect(result.current?.code).toBe("de"));
    rerender("fr");
    expect(result.current?.code).not.toBe("de");
    await waitFor(() => expect(result.current?.code).toBe("fr"));
  });

  it("keeps the calendar usable in English when a language cannot be downloaded", async () => {
    const locale = await orEnglish(Promise.reject(new Error("locale chunk unavailable")));
    expect(locale.code).toBe("en-US");
  });
});
