import type { ModalityPlugin } from "@yggdrasil/plugin-api";
import { createIntl } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { catalogMessages } from "./catalogPlugins.ts";
import { addPluginMessages, messagesOf, resetPluginMessagesForTests } from "./i18n/index.ts";
import {
  deidDescription,
  deidName,
  formatName,
  modalityName,
  pluginMessage,
  typeName,
} from "./pluginText.ts";
import { refusalReason } from "./upload/ingest.ts";

afterEach(resetPluginMessagesForTests);

const ID = "org.example.photos";

function intlIn(locale: "en" | "it") {
  return createIntl({ locale, defaultLocale: "en", messages: messagesOf(locale) });
}

describe("catalog plugins' messages", () => {
  it("join the app's catalogs, English under the language's own", () => {
    addPluginMessages({
      en: { [`${ID}.name`]: "Photos", [`${ID}.only`]: "English only" },
      it: { [`${ID}.name`]: "Foto" },
    });
    expect(messagesOf("it")[`${ID}.name`]).toBe("Foto");
    expect(messagesOf("it")[`${ID}.only`]).toBe("English only");
    expect(messagesOf("en")[`${ID}.name`]).toBe("Photos");
    // The app's messages stay, and keep both languages' IDs alike.
    expect(messagesOf("it")["admin.plugins.heading"]).toBeDefined();
    expect(Object.keys(messagesOf("it")).sort()).toEqual(Object.keys(messagesOf("en")).sort());
  });

  it("never replace an app message", () => {
    const appId = "admin.plugins.heading";
    const before = messagesOf("en")[appId];
    addPluginMessages({ en: { [appId]: "Hijacked" } });
    expect(messagesOf("en")[appId]).toBe(before);
  });

  it("take a regional catalog for its language", () => {
    addPluginMessages({
      en: { [`${ID}.name`]: "Photos" },
      "it-CH": { [`${ID}.name`]: "Fotografie" },
    });
    expect(messagesOf("it")[`${ID}.name`]).toBe("Fotografie");
  });

  it("are checked to lie under the package's ID", () => {
    expect(catalogMessages(ID, { [`${ID}.a`]: "A" })).toEqual({ [`${ID}.a`]: "A" });
    expect(() => catalogMessages(ID, { "admin.plugins.heading": "A" })).toThrow();
    expect(() => catalogMessages(ID, { [`${ID}.a`]: 1 })).toThrow();
    expect(() => catalogMessages(ID, ["a"])).toThrow();
  });
});

describe("what the app shows for a plugin", () => {
  const plugin = {
    descriptor: {
      id: ID,
      version: "1.0.0",
      name: "Photos",
      category: "clinical-photography",
      formats: [{ id: "jpeg", name: "JPEG photo" }],
    },
    messageIds: { name: `${ID}.name`, formats: { jpeg: `${ID}.format.jpeg` } },
  } as unknown as ModalityPlugin;

  it("is translated by the IDs the plugin names, else English", () => {
    addPluginMessages({ it: { [`${ID}.name`]: "Foto", [`${ID}.type`]: "Valutazione" } });
    const it = intlIn("it");
    expect(modalityName(it, plugin)).toBe("Foto");
    // No Italian for the format: its English text.
    expect(formatName(it, plugin, { id: "jpeg", name: "JPEG photo" })).toBe("JPEG photo");
    expect(typeName(it, { name: "Rating", nameId: `${ID}.type` })).toBe("Valutazione");
    expect(typeName(it, { name: "Rating" })).toBe("Rating");
    const choice = { id: "strip", name: "Strip", description: "Removes metadata" };
    expect(deidName(it, { ...choice, nameId: `${ID}.missing` })).toBe("Strip");
    expect(deidDescription(it, choice)).toBe("Removes metadata");
    expect(modalityName(intlIn("en"), plugin)).toBe("Photos");
  });

  it("formats a refusal's values", () => {
    addPluginMessages({ it: { [`${ID}.view`]: "{name}: nessuna vista" } });
    const reason = {
      id: `${ID}.view`,
      defaultMessage: "{name}: no view",
      values: { name: "a.jpg" },
    };
    expect(pluginMessage(intlIn("it"), reason)).toBe("a.jpg: nessuna vista");
    expect(pluginMessage(intlIn("en"), reason)).toBe("a.jpg: no view");
  });
});

describe("refusalReason", () => {
  it("keeps a message and drops anything else", () => {
    const reason = { id: `${ID}.view`, defaultMessage: "No view", values: { count: 2 } };
    expect(refusalReason(reason)).toEqual(reason);
    expect(refusalReason({ id: `${ID}.view`, defaultMessage: "No view" })).toEqual({
      id: `${ID}.view`,
      defaultMessage: "No view",
    });
    expect(refusalReason(undefined)).toBeUndefined();
    expect(refusalReason({ id: "", defaultMessage: "x" })).toBeUndefined();
    expect(refusalReason({ id: "a", defaultMessage: "x", values: { a: {} } })).toBeUndefined();
  });
});
