import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  browserLocale,
  chooseLocale,
  currentLocale,
  followAccountLocale,
  loadCatalog,
  localeReady,
  messagesOf,
  resetLocaleForTests,
  selectKey,
} from "./index.ts";

afterEach(() => resetLocaleForTests("en"));

describe("the Italian catalog", () => {
  it("switches the interface once it is in", async () => {
    resetLocaleForTests("en");
    chooseLocale("it", true);
    expect(currentLocale()).toBe("it");
    await localeReady();
    expect(document.documentElement.lang).toBe("it");
    expect(messagesOf("it")["shell.nav.overview"]).toBe("Panoramica");
  });
});

// The rest switch synchronously: the catalog is in.
beforeAll(() => loadCatalog("it"));

describe("the interface language", () => {
  it("follows the browser's first language the app speaks", () => {
    expect(browserLocale(["it-IT", "en"])).toBe("it");
    expect(browserLocale(["fr-FR", "IT"])).toBe("it");
    expect(browserLocale(["de", "fr"])).toBe("en");
    expect(browserLocale([])).toBe("en");
  });

  it("takes the account's choice once the account is known", () => {
    expect(followAccountLocale("it")).toBeNull();
    expect(currentLocale()).toBe("it");
    expect(document.documentElement.lang).toBe("it");
    expect(followAccountLocale(null)).toBeNull();
    expect(currentLocale()).toBe("it");
  });

  it("sends a choice made while signed out to the account at the next sign-in", () => {
    chooseLocale("it", false);
    expect(followAccountLocale("en")).toBe("it");
    expect(currentLocale()).toBe("it");
    // Sent once: the account's answer rules from then on.
    expect(followAccountLocale("en")).toBeNull();
    expect(currentLocale()).toBe("en");
  });

  it("keeps a signed-in choice without sending it again", () => {
    chooseLocale("it", true);
    expect(followAccountLocale("it")).toBeNull();
    expect(currentLocale()).toBe("it");
  });

  it("has an Italian catalog with every English ID", () => {
    expect(Object.keys(messagesOf("it")).sort()).toEqual(Object.keys(messagesOf("en")).sort());
  });

  it("turns runtime values into select keys the parser takes", () => {
    expect(selectKey("signed-out")).toBe("signedOut");
    expect(selectKey("mic-not-found")).toBe("micNotFound");
    expect(selectKey("idle")).toBe("idle");
  });
});
