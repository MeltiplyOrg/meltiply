import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { readFunctionalStorage, writeFunctionalStorage } from "@meltiply/ui/cookie-consent";

import { isDevMode } from "@/lib/env";
import { TranslationContext } from "@/lib/translation-context";

import statusEn from "../locales/en/status.json";
import { isPseudoLocalized, pseudoLocaleEvent, pseudoLocalize } from "./pseudo-locale";

const placeholderPattern = /\{(\w+)\}/g;

export const supportedLanguages = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "pt-BR", label: "Português (Brasil)" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "it", label: "Italiano" },
  { code: "zh", label: "简体中文" },
  { code: "vi", label: "Tiếng Việt" },
] as const;

export type Language = (typeof supportedLanguages)[number]["code"];
export type TranslationValues = Record<string, number | string>;

const languageStorageKey = "meltiply.language";

type LocaleCatalog = {
  ui: Record<string, string>;
  status: Record<string, string>;
};

type LocaleLoader = () => Promise<LocaleCatalog>;

// Only the active language's catalog is fetched. English UI copy is the
// message key itself, so English needs no UI catalog chunk.
const localeLoaders: Record<Language, LocaleLoader> = {
  en: () => Promise.resolve({ ui: {}, status: statusEn }),
  es: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/es/ui.json"),
      import("../locales/es/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  "pt-BR": async () => {
    const [ui, status] = await Promise.all([
      import("../locales/pt-BR/ui.json"),
      import("../locales/pt-BR/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  fr: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/fr/ui.json"),
      import("../locales/fr/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  de: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/de/ui.json"),
      import("../locales/de/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  it: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/it/ui.json"),
      import("../locales/it/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  zh: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/zh/ui.json"),
      import("../locales/zh/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
  vi: async () => {
    const [ui, status] = await Promise.all([
      import("../locales/vi/ui.json"),
      import("../locales/vi/status.json"),
    ]);
    return { ui: ui.default, status: status.default };
  },
};

const loadedCatalogs = new Map<Language, LocaleCatalog>([["en", { ui: {}, status: statusEn }]]);
const catalogLoads = new Map<Language, Promise<void>>();

export function loadLanguage(language: Language): Promise<void> {
  if (loadedCatalogs.has(language)) return Promise.resolve();
  const pending = catalogLoads.get(language);
  if (pending) return pending;
  const load = (async () => {
    try {
      loadedCatalogs.set(language, await localeLoaders[language]());
    } finally {
      catalogLoads.delete(language);
    }
  })();
  catalogLoads.set(language, load);
  return load;
}

export async function preloadStoredLanguage(): Promise<Language> {
  const language = readStoredLanguage();
  await loadLanguage(language);
  return language;
}

function interpolate(message: string, values?: TranslationValues): string {
  if (!values) return message;
  return message.replace(placeholderPattern, (match, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

function lookupMessage(language: Language, message: string): string {
  return loadedCatalogs.get(language)?.ui[message] ?? message;
}

function translateNodes(
  language: Language,
  message: string,
  values: Record<string, ReactNode>,
): ReactNode {
  const parts: ReactNode[] = [];
  const template = lookupMessage(language, message);
  let cursor = 0;
  for (const match of template.matchAll(placeholderPattern)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push(template.slice(cursor, start));
    parts.push(
      <Fragment key={`${match[1]}-${start}`}>
        {Object.hasOwn(values, match[1]) ? values[match[1]] : match[0]}
      </Fragment>,
    );
    cursor = start + match[0].length;
  }
  if (cursor < template.length) parts.push(template.slice(cursor));

  if (!isDevMode() || !isPseudoLocalized()) return parts;
  return parts.map((part) => (typeof part === "string" ? pseudoLocalize(part) : part));
}

export function translate(language: Language, message: string, values?: TranslationValues): string {
  const translated = interpolate(lookupMessage(language, message), values);
  return isDevMode() && isPseudoLocalized() ? pseudoLocalize(translated) : translated;
}

function translateStatus(language: Language, status: string): string {
  const label = loadedCatalogs.get(language)?.status[status] ?? status.replaceAll("_", " ");
  return isDevMode() && isPseudoLocalized() ? pseudoLocalize(label) : label;
}

function isLanguage(code: string): code is Language {
  return supportedLanguages.some((language) => language.code === code);
}

function readStoredLanguage(): Language {
  const stored = readFunctionalStorage(languageStorageKey);
  return stored !== null && isLanguage(stored) ? stored : "en";
}

type I18nContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (message: string, values?: TranslationValues) => string;
  tStatus: (status: string) => string;
};

const defaultValue: I18nContextValue = {
  language: "en",
  setLanguage: () => undefined,
  t: (message, values) => translate("en", message, values),
  tStatus: (status) => translateStatus("en", status),
};

const I18nContext = createContext<I18nContextValue>(defaultValue);

type I18nProviderProps = {
  children: React.ReactNode;
  loadingFallback?: React.ReactNode;
};

export function I18nProvider({ children, loadingFallback }: I18nProviderProps): React.ReactElement {
  const [catalogState, setCatalogState] = useState<{
    language: Language;
    isReady: boolean;
  }>(() => {
    const language = readStoredLanguage();
    return { language, isReady: loadedCatalogs.has(language) };
  });
  const { language, isReady } = catalogState;
  const latestRequestedRef = useRef(catalogState.language);
  const [pseudoTick, setPseudoTick] = useState(0);

  useEffect(() => {
    if (isReady) return;
    let isCurrent = true;
    const markReady = () => {
      if (isCurrent) {
        setCatalogState((previous) =>
          previous.language === language ? { ...previous, isReady: true } : previous,
        );
      }
    };
    void loadLanguage(language).then(markReady, markReady);
    return () => {
      isCurrent = false;
    };
  }, [isReady, language]);

  const setLanguage = useCallback((nextLanguage: Language) => {
    latestRequestedRef.current = nextLanguage;
    writeFunctionalStorage(languageStorageKey, nextLanguage);
    if (loadedCatalogs.has(nextLanguage)) {
      setCatalogState({ language: nextLanguage, isReady: true });
      return;
    }
    const markReady = () => {
      if (latestRequestedRef.current !== nextLanguage) return;
      setCatalogState({ language: nextLanguage, isReady: true });
    };
    void loadLanguage(nextLanguage).then(markReady, markReady);
  }, []);

  useLayoutEffect(() => {
    if (!isDevMode()) return;
    const onPseudoToggle = () => setPseudoTick((tick) => tick + 1);
    window.addEventListener(pseudoLocaleEvent, onPseudoToggle);
    return () => window.removeEventListener(pseudoLocaleEvent, onPseudoToggle);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) {
      description.content = translate(
        language,
        "Prepare assets, schedule distribution, monitor provider state, and respond to your audience from one dependable workspace.",
      );
    }
  }, [isReady, language]);
  const value = useMemo<I18nContextValue>(() => {
    void pseudoTick;
    return {
      language,
      setLanguage,
      t: (message, values) => translate(language, message, values),
      tStatus: (status) => translateStatus(language, status),
    };
  }, [language, setLanguage, pseudoTick]);

  if (!isReady) {
    return (
      <I18nContext value={value}>
        <TranslationContext value={value.t}>{loadingFallback ?? <Fragment />}</TranslationContext>
      </I18nContext>
    );
  }
  return (
    <I18nContext value={value}>
      <TranslationContext value={value.t}>{children}</TranslationContext>
    </I18nContext>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function Trans({
  message,
  values,
}: {
  message: string;
  values: Record<string, ReactNode>;
}): React.ReactElement {
  const { language } = useI18n();
  return <>{translateNodes(language, message, values)}</>;
}
