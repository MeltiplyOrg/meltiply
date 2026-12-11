import {
  Children,
  Fragment,
  useCallback,
  useEffect,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { setupI18n, type I18n, type Messages } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import {
  I18nProvider as LinguiI18nProvider,
  Trans as LinguiTrans,
  type TransProps,
  type TransRenderProps,
} from "@lingui/react";

import { isDevMode } from "@/lib/env";
import { supportedLanguages, useI18n, type Language } from "@/lib/i18n";

import enPilot from "../locales/en/pilot.json";
import { isPseudoLocalized, pseudoLocalize } from "./pseudo-locale";

export const bulkSelectedMessage =
  "{count, plural, one {<count>#</count> selected} other {<count>#</count> selected}}";
export const postsBulkDeleteConfirmMessage =
  "{count, plural, one {Delete # post?} other {Delete # posts?}}";
export const postsBulkDeleteResultMessage =
  "{outcome, select, single {Post deleted} partial {Deleted {succeeded} of {total, plural, one {# post} other {# posts}}} other {Deleted {count, plural, one {# post} other {# posts}}}}";
export const postsBulkDeleteRemainingMessage =
  "{failed, plural, one {# post could not be deleted and remains selected.} other {# posts could not be deleted and remain selected.}}";
export const channelsBulkDisconnectConfirmMessage =
  "{count, plural, one {Disconnect # channel?} other {Disconnect # channels?}}";
export const channelsBulkDisconnectResultMessage =
  "{outcome, select, single {Channel disconnected} partial {{succeeded} of {total, plural, one {# channel} other {# channels}} disconnected} other {{count, plural, one {# channel} other {# channels}} disconnected}}";
export const channelsBulkDisconnectRemainingMessage =
  "{failed, plural, one {# channel could not be disconnected and remains selected.} other {# channels could not be disconnected and remain selected.}}";

export const pilotI18n = setupI18n({ locale: "en", messages: { en: enPilot } });
pilotI18n.setMessagesCompiler(compileMessage);

const pilotCatalogLoaders: Record<Language, () => Promise<Messages>> = {
  en: async () => (await import("../locales/en/pilot.json")).default,
  es: async () => (await import("../locales/es/pilot.json")).default,
  "pt-BR": async () => (await import("../locales/pt-BR/pilot.json")).default,
  fr: async () => (await import("../locales/fr/pilot.json")).default,
  de: async () => (await import("../locales/de/pilot.json")).default,
  it: async () => (await import("../locales/it/pilot.json")).default,
  zh: async () => (await import("../locales/zh/pilot.json")).default,
  vi: async () => (await import("../locales/vi/pilot.json")).default,
};

function loadPilotCatalog(language: Language): Promise<Messages> {
  return pilotCatalogLoaders[language]();
}

const pilotLanguageCodes = new Set<string>(supportedLanguages.map((language) => language.code));

export type PilotCatalogLoader = (language: Language) => Promise<Messages>;

export function createPilotLanguageActivator(
  i18n: I18n,
  loadCatalog: PilotCatalogLoader,
): (language: Language) => Promise<void> {
  const loadedPilotLanguages = new Set<Language>(["en"]);
  const pilotLoads = new Map<Language, Promise<void>>();
  let latestPilotLanguage: Language = "en";
  return (language: Language): Promise<void> => {
    const target: Language = pilotLanguageCodes.has(language) ? language : "en";
    latestPilotLanguage = target;
    if (loadedPilotLanguages.has(target)) {
      i18n.activate(target);
      return Promise.resolve();
    }
    const pending = pilotLoads.get(target);
    if (pending) return pending;
    i18n.activate("en");
    const load = (async () => {
      try {
        const messages = await loadCatalog(target);
        i18n.load(target, messages);
        loadedPilotLanguages.add(target);
        if (latestPilotLanguage === target) i18n.activate(target);
      } catch {
        if (latestPilotLanguage === target) i18n.activate("en");
      } finally {
        pilotLoads.delete(target);
      }
    })();
    pilotLoads.set(target, load);
    return load;
  };
}

export const activatePilotLanguage = createPilotLanguageActivator(pilotI18n, loadPilotCatalog);

function subscribePilot(onStoreChange: () => void): () => void {
  return pilotI18n.on("change", onStoreChange);
}

function pilotLocaleSnapshot(): string {
  return pilotI18n.locale;
}

function pilotServerSnapshot(): string {
  return "en";
}

type PilotValues = Record<string, number | string>;
export type PilotTranslate = (id: string, message: string, values?: PilotValues) => string;

export function usePilotT(): PilotTranslate {
  const { language } = useI18n();
  useEffect(() => {
    void activatePilotLanguage(language);
  }, [language]);
  useSyncExternalStore(subscribePilot, pilotLocaleSnapshot, pilotServerSnapshot);
  return useCallback<PilotTranslate>((id, message, values) => {
    const translated = pilotI18n._({ id, message, values });
    return isDevMode() && isPseudoLocalized() ? pseudoLocalize(translated) : translated;
  }, []);
}

function isTextNode(node: ReactNode): node is string {
  return String(node) === node;
}

function renderPilotTranslation({ translation }: TransRenderProps): ReactElement {
  if (!isDevMode() || !isPseudoLocalized()) return <>{translation}</>;
  const nodes = Children.toArray(translation);
  return (
    <>
      {nodes.map((node, index) =>
        isTextNode(node) ? <Fragment key={index}>{pseudoLocalize(node)}</Fragment> : node,
      )}
    </>
  );
}

export function PilotTrans({
  id,
  message,
  values,
  components,
}: {
  id: string;
  message: string;
  values?: TransProps["values"];
  components?: TransProps["components"];
}): ReactElement {
  const { language } = useI18n();
  useEffect(() => {
    void activatePilotLanguage(language);
  }, [language]);
  return (
    <LinguiI18nProvider i18n={pilotI18n}>
      <LinguiTrans
        id={id}
        message={message}
        values={values}
        components={components}
        render={renderPilotTranslation}
      />
    </LinguiI18nProvider>
  );
}
