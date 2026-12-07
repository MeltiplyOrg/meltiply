import { useEffect, useState } from "react";
import { enUS } from "react-day-picker/locale/en-US";
import type { Language } from "@/lib/i18n";

type CalendarLocale = typeof enUS;

const CALENDAR_LOCALES = {
  de: async () => (await import("react-day-picker/locale/de")).de,
  en: async () => enUS,
  es: async () => (await import("react-day-picker/locale/es")).es,
  fr: async () => (await import("react-day-picker/locale/fr")).fr,
  it: async () => (await import("react-day-picker/locale/it")).it,
  "pt-BR": async () => (await import("react-day-picker/locale/pt-BR")).ptBR,
  vi: async () => (await import("react-day-picker/locale/vi")).vi,
  zh: async () => (await import("react-day-picker/locale/zh-CN")).zhCN,
} satisfies Record<Language, () => Promise<CalendarLocale>>;

export function orEnglish(loading: Promise<CalendarLocale>): Promise<CalendarLocale> {
  return loading.catch(() => enUS);
}

export function useCalendarLocale(language: Language): CalendarLocale | undefined {
  const [loaded, setLoaded] = useState<{ language: Language; locale: CalendarLocale }>();
  useEffect(() => {
    let current = true;
    void orEnglish(CALENDAR_LOCALES[language]()).then((locale) => {
      if (current) setLoaded({ language, locale });
    });
    return () => {
      current = false;
    };
  }, [language]);
  if (language === "en") return enUS;
  return loaded?.language === language ? loaded.locale : undefined;
}
