import { describe, expect, test } from "vitest";
import { EN, IT, languageOf } from "../src/i18n.ts";

/** A message's arguments and plural cases, as text: what a translation must keep. */
const shape = (message: string) =>
  [...message.matchAll(/\{(\w+)(?:, (\w+))?/g)]
    .map((match) => `${match[1]}:${match[2] ?? ""}`)
    .sort();

describe("the plugin's catalogs", () => {
  test("Italian translates every English message, and nothing else", () => {
    expect(Object.keys(IT).sort()).toEqual(Object.keys(EN).sort());
  });

  test.each(Object.keys(EN))("%s keeps its arguments", (id) => {
    expect(shape(IT[id] ?? "")).toEqual(shape(EN[id] ?? ""));
  });

  test("IDs are namespaced under the plugin", () => {
    for (const id of Object.keys(EN))
      expect(id).toMatch(/^dental\.[a-z][A-Za-z0-9]*(\.[a-zA-Z0-9]+)*$/);
  });

  test("the app's locale picks the language", () => {
    expect(languageOf("it-IT")).toBe("it");
    expect(languageOf("en")).toBe("en");
    expect(languageOf("fr")).toBe("en");
  });
});
