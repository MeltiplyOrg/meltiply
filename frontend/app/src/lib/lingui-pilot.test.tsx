// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { setupI18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { writeCookieConsent } from "@meltiply/ui/cookie-consent";

import { I18nProvider, supportedLanguages, useI18n, type Language } from "./i18n";
import {
  activatePilotLanguage,
  bulkSelectedMessage,
  createPilotLanguageActivator,
  channelsBulkDisconnectConfirmMessage,
  channelsBulkDisconnectRemainingMessage,
  channelsBulkDisconnectResultMessage,
  PilotTrans,
  pilotI18n,
  postsBulkDeleteConfirmMessage,
  postsBulkDeleteRemainingMessage,
  postsBulkDeleteResultMessage,
  usePilotT,
} from "./lingui-pilot";
import { setPseudoLocalization } from "./pseudo-locale";
import enPilot from "../locales/en/pilot.json";

const selectedByLocale: Record<Language, [string, string]> = {
  en: ["<count>1</count> selected", "<count>3</count> selected"],
  es: ["<count>1</count> seleccionado", "<count>3</count> seleccionados"],
  "pt-BR": ["<count>1</count> selecionado", "<count>3</count> selecionados"],
  fr: ["<count>1</count> sélectionné", "<count>3</count> sélectionnés"],
  de: ["<count>1</count> ausgewählt", "<count>3</count> ausgewählt"],
  it: ["<count>1</count> selezionato", "<count>3</count> selezionati"],
  zh: ["已选择 <count>1</count>", "已选择 <count>3</count>"],
  vi: ["<count>1</count> đã chọn", "<count>3</count> đã chọn"],
};

const partialByLocale: Record<Language, string> = {
  en: "Deleted 2 of 5 posts",
  es: "Se eliminaron 2 de 5 publicaciones",
  "pt-BR": "2 de 5 publicações excluídas",
  fr: "2 sur 5 publications supprimées",
  de: "2 von 5 Beiträgen gelöscht",
  it: "Eliminate 2 di 5 pubblicazioni",
  zh: "已删除 2 / 5 个帖子",
  vi: "Đã xóa 2 trong số 5 bài viết",
};

function SelectedProbe({ count }: { count: number }) {
  return (
    <PilotTrans
      id="bulk.selected"
      message={bulkSelectedMessage}
      values={{ count }}
      components={{ count: <strong /> }}
    />
  );
}

function PartialProbe() {
  const pt = usePilotT();
  return (
    <output>
      {pt("posts.bulkDelete.result", postsBulkDeleteResultMessage, {
        outcome: "partial",
        succeeded: 2,
        total: 5,
        count: 2,
      })}
    </output>
  );
}

function SwitchProbe() {
  const { language, setLanguage } = useI18n();
  const pt = usePilotT();
  return (
    <div>
      <button type="button" onClick={() => setLanguage("fr")}>
        Switch
      </button>
      <output>
        {language}{" "}
        {pt("posts.bulkDelete.result", postsBulkDeleteResultMessage, {
          outcome: "partial",
          succeeded: 2,
          total: 5,
          count: 2,
        })}
      </output>
    </div>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  writeCookieConsent({ functional: true });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("Lingui pilot catalogs", () => {
  it("keeps the source constants in sync with the English catalog", () => {
    expect(enPilot).toEqual({
      "bulk.selected": bulkSelectedMessage,
      "posts.bulkDelete.confirm": postsBulkDeleteConfirmMessage,
      "posts.bulkDelete.result": postsBulkDeleteResultMessage,
      "posts.bulkDelete.remaining": postsBulkDeleteRemainingMessage,
      "channels.bulkDisconnect.confirm": channelsBulkDisconnectConfirmMessage,
      "channels.bulkDisconnect.result": channelsBulkDisconnectResultMessage,
      "channels.bulkDisconnect.remaining": channelsBulkDisconnectRemainingMessage,
    });
  });

  it("covers every message in every locale with its plural categories", async () => {
    const pilotCatalogs: Record<Language, Record<string, string>> = {
      en: enPilot,
      es: (await import("../locales/es/pilot.json")).default,
      "pt-BR": (await import("../locales/pt-BR/pilot.json")).default,
      fr: (await import("../locales/fr/pilot.json")).default,
      de: (await import("../locales/de/pilot.json")).default,
      it: (await import("../locales/it/pilot.json")).default,
      zh: (await import("../locales/zh/pilot.json")).default,
      vi: (await import("../locales/vi/pilot.json")).default,
    };
    for (const { code } of supportedLanguages) {
      const catalog = pilotCatalogs[code];
      expect(Object.keys(catalog).sort(), code).toEqual(Object.keys(enPilot).sort());
      const categories = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
      for (const message of Object.values(catalog)) {
        expect(message.trim(), code).not.toBe("");
        for (const category of categories) {
          expect(message, `${code} ${category}`).toContain(`${category} {`);
        }
      }
      expect(catalog["bulk.selected"], code).toContain("<count>");
    }
  });

  it("renders grammatically correct plurals in every locale", async () => {
    for (const { code } of supportedLanguages) {
      await activatePilotLanguage(code);
      const [one, other] = selectedByLocale[code];
      expect(
        pilotI18n._({ id: "bulk.selected", message: bulkSelectedMessage, values: { count: 1 } }),
        code,
      ).toBe(one);
      expect(
        pilotI18n._({ id: "bulk.selected", message: bulkSelectedMessage, values: { count: 3 } }),
        code,
      ).toBe(other);
    }
  });

  it("renders select outcomes in every locale", async () => {
    for (const { code } of supportedLanguages) {
      await activatePilotLanguage(code);
      expect(
        pilotI18n._("posts.bulkDelete.result", {
          outcome: "partial",
          succeeded: 2,
          total: 5,
          count: 2,
        }),
        code,
      ).toBe(partialByLocale[code]);
    }
    await activatePilotLanguage("en");
    expect(
      pilotI18n._("posts.bulkDelete.result", {
        outcome: "single",
        succeeded: 1,
        total: 1,
        count: 1,
      }),
    ).toBe("Post deleted");
    expect(
      pilotI18n._("posts.bulkDelete.result", {
        outcome: "other",
        succeeded: 3,
        total: 3,
        count: 3,
      }),
    ).toBe("Deleted 3 posts");
    expect(
      pilotI18n._("channels.bulkDisconnect.result", {
        outcome: "partial",
        succeeded: 1,
        total: 3,
        count: 1,
      }),
    ).toBe("1 of 3 channels disconnected");
    expect(
      pilotI18n._({
        id: "posts.bulkDelete.confirm",
        message: postsBulkDeleteConfirmMessage,
        values: { count: 1 },
      }),
    ).toBe("Delete 1 post?");
    expect(
      pilotI18n._({
        id: "posts.bulkDelete.remaining",
        message: postsBulkDeleteRemainingMessage,
        values: { failed: 1 },
      }),
    ).toBe("1 post could not be deleted and remains selected.");
    expect(
      pilotI18n._({
        id: "channels.bulkDisconnect.remaining",
        message: channelsBulkDisconnectRemainingMessage,
        values: { failed: 2 },
      }),
    ).toBe("2 channels could not be disconnected and remain selected.");
  });

  it("falls back to the source message for a missing id", async () => {
    await activatePilotLanguage("fr");
    expect(
      pilotI18n._({
        id: "missing.pilot.id",
        message: "{count, plural, one {# thing} other {# things}}",
        values: { count: 2 },
      }),
    ).toBe("2 things");
  });

  it("falls back to English while a catalog loads and when the load fails", async () => {
    const frPilot = (await import("../locales/fr/pilot.json")).default;
    const freshI18n = setupI18n({ locale: "fr", messages: { en: enPilot, fr: frPilot } });
    freshI18n.setMessagesCompiler(compileMessage);
    let attempts = 0;
    const activateWithFailingLoader = createPilotLanguageActivator(freshI18n, async () => {
      attempts += 1;
      throw new Error("catalog chunk failed to load");
    });
    const activation = activateWithFailingLoader("fr");
    expect(freshI18n.locale).toBe("en");
    await expect(activation).resolves.toBeUndefined();
    expect(attempts).toBe(1);
    expect(freshI18n.locale).toBe("en");
    expect(
      freshI18n._({
        id: "posts.bulkDelete.confirm",
        message: postsBulkDeleteConfirmMessage,
        values: { count: 1 },
      }),
    ).toBe("Delete 1 post?");
    await expect(activateWithFailingLoader("fr")).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    expect(freshI18n.locale).toBe("en");
  });
});

describe("Lingui pilot React surface", () => {
  it("interpolates React nodes into the selected count", async () => {
    await activatePilotLanguage("en");
    const { container } = render(
      <I18nProvider>
        <SelectedProbe count={3} />
      </I18nProvider>,
    );

    await waitFor(() => expect(container.textContent).toBe("3 selected"));
    expect(container.querySelector("strong")?.textContent).toBe("3");
  });

  it("pseudo-localizes pilot strings and keeps rich nodes intact", async () => {
    await activatePilotLanguage("en");
    setPseudoLocalization(true);
    try {
      const { container } = render(
        <I18nProvider>
          <SelectedProbe count={3} />
          <PartialProbe />
        </I18nProvider>,
      );

      expect((await screen.findAllByText(/⟦/)).length).toBeGreaterThan(0);
      expect(container.querySelector("strong")?.textContent).toBe("3");
      const output = container.querySelector("output");
      expect(output?.textContent).toMatch(/^⟦/u);
      expect(output?.textContent).toContain("2");
      expect(output?.textContent).not.toContain("Deleted");
    } finally {
      setPseudoLocalization(false);
    }
  });

  it("switches pilot copy with the active language", async () => {
    await activatePilotLanguage("en");
    render(
      <I18nProvider>
        <SwitchProbe />
      </I18nProvider>,
    );

    expect(await screen.findByText("en Deleted 2 of 5 posts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(await screen.findByText("fr 2 sur 5 publications supprimées")).toBeInTheDocument();
  });
});
