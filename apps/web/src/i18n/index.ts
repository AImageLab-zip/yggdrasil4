/**
 * The interface languages: English, the source catalog extracted from the code
 * (`scripts/messages.ts`), and Italian, translated from it (`it.json`, checked against `en.json`
 * by `node scripts/messages.ts check`).
 *
 * Catalog plugins bring their own catalogs (`docs/architecture.md` §36): the loader adds them
 * (`addPluginMessages`) before the app renders, and `messagesOf` merges them under the app's
 * messages, so what the app shows for a plugin and the plugin's own components translate through
 * the same React Intl. Their IDs lie under the plugin's package ID, so they meet no app ID, and
 * they never enter `en.json`, `it.json` or the catalog checks.
 *
 * The language is the account's choice (`Me.locale`, `PUT /v1/me/locale`), so it follows the
 * account to every browser; before the account chooses, the browser's language decides. This
 * browser keeps the last choice in localStorage, to start in it before the server answers and on
 * the sign-in page; a choice made while signed out is sent to the account at the next sign-in.
 */
import { useSyncExternalStore } from "react";
import en from "./en.json";
import it from "./it.json";

export const LOCALES = ["en", "it"] as const;
export type Locale = (typeof LOCALES)[number];

const CATALOGS: Record<Locale, Record<string, string>> = { en, it };

/** The English catalog and its locale, for tests that render outside the app. */
export const locale: Locale = "en";
export const messages: Record<string, string> = en;

/** Each language's name in itself, for the switch. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", it: "Italiano" };

/** Catalog plugins' messages by language tag (`en`, `it`, `pt-BR`), merged in loading order. */
const pluginCatalogs = new Map<string, Record<string, string>>();
const merged = new Map<Locale, Record<string, string>>();

/**
 * Adds a catalog plugin's messages, by language tag. The loader checked that every ID lies under
 * the plugin's package ID; an app ID is never replaced all the same.
 */
export function addPluginMessages(
  catalogs: Readonly<Record<string, Readonly<Record<string, string>>>>,
): void {
  for (const [tag, catalog] of Object.entries(catalogs)) {
    const into = pluginCatalogs.get(tag) ?? {};
    for (const [id, text] of Object.entries(catalog)) {
      if (!(id in en)) into[id] = text;
    }
    pluginCatalogs.set(tag, into);
  }
  merged.clear();
}

/** For tests: forget the catalog plugins' messages. */
export function resetPluginMessagesForTests(): void {
  pluginCatalogs.clear();
  merged.clear();
}

/**
 * The plugins' messages in `locale`: English under the language's own (the base language's, then
 * a regional one's, as `pt` under `pt-BR`), so that a plugin without the language shows English.
 */
function pluginMessagesOf(locale: Locale): Record<string, string> {
  const regional = [...pluginCatalogs.keys()].filter((tag) => tag.startsWith(`${locale}-`));
  return Object.assign(
    {},
    pluginCatalogs.get("en"),
    ...regional.map((tag) => pluginCatalogs.get(tag)),
    pluginCatalogs.get(locale),
  );
}

/** The app's messages in `locale`, with the catalog plugins' under them. */
export function messagesOf(locale: Locale): Record<string, string> {
  if (pluginCatalogs.size === 0) return CATALOGS[locale];
  let messages = merged.get(locale);
  if (!messages) {
    messages = { ...pluginMessagesOf(locale), ...CATALOGS[locale] };
    merged.set(locale, messages);
  }
  return messages;
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** The first of the browser's preferred languages the app speaks, else English. */
export function browserLocale(
  languages: readonly string[] = globalThis.navigator?.languages ?? [],
): Locale {
  for (const tag of languages) {
    const base = tag.toLowerCase().split("-")[0];
    if (isLocale(base)) return base;
  }
  return "en";
}

/**
 * A runtime value as an ICU `select` key: the message parser takes no hyphen in a key, so
 * `signed-out` is matched as `signedOut`.
 */
export function selectKey(value: string): string {
  return value.replace(/-([a-z0-9])/g, (_, next: string) => next.toUpperCase());
}

const CHOSEN = "ygg-locale";
const PENDING = "ygg-locale-pending";

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
  } catch {
    // Storage blocked: the choice lasts for this page; the account keeps it when signed in.
  }
}

function initial(): Locale {
  const stored = read(CHOSEN);
  return isLocale(stored) ? stored : browserLocale();
}

let current: Locale = initial();
const listeners = new Set<() => void>();

function apply(locale: Locale): void {
  if (globalThis.document) globalThis.document.documentElement.lang = locale;
  if (locale === current) return;
  current = locale;
  for (const listener of listeners) listener();
}
apply(current);

export function currentLocale(): Locale {
  return current;
}

/** The interface language, re-rendering when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/**
 * The person chose `locale` here. `signedIn`: the caller sends it to the account; otherwise it
 * waits for the next sign-in (`takePendingLocale`).
 */
export function chooseLocale(locale: Locale, signedIn: boolean): void {
  write(CHOSEN, locale);
  write(PENDING, signedIn ? null : "1");
  apply(locale);
}

/** The account's language as the server knows it: it wins over this browser's, unless a choice
 * made here while signed out still has to reach the account (returned, and then forgotten). */
export function followAccountLocale(accountLocale: string | null | undefined): Locale | null {
  if (read(PENDING) === "1" && isLocale(read(CHOSEN))) {
    write(PENDING, null);
    return current;
  }
  if (isLocale(accountLocale)) {
    write(CHOSEN, accountLocale);
    apply(accountLocale);
  }
  return null;
}

/** For tests: start again from the browser's language. */
export function resetLocaleForTests(locale?: Locale): void {
  write(CHOSEN, null);
  write(PENDING, null);
  apply(locale ?? browserLocale());
}
