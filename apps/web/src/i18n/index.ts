/**
 * The interface languages: English, the source catalog extracted from the code
 * (`scripts/messages.ts`), and Italian, translated from it (`it.json`, checked against `en.json`
 * by `node scripts/messages.ts check`).
 *
 * Catalog plugins bring their own catalogs (`docs/architecture.md` §36): the loader adds them
 * (`addPluginMessages`) before the first signed-in page renders, and `messagesOf` merges them
 * under the app's
 * messages, so what the app shows for a plugin and the plugin's own components translate through
 * the same React Intl. Their IDs lie under the plugin's package ID, so they meet no app ID, and
 * they never enter `en.json`, `it.json` or the catalog checks.
 *
 * The language is the account's choice (`Me.locale`, `PUT /v1/me/locale`), so it follows the
 * account to every browser; before the account chooses, the browser's language decides. This
 * browser keeps the last choice in localStorage, to start in it before the server answers and on
 * the sign-in page; a choice made while signed out is sent to the account at the next sign-in.
 *
 * English is in the entry chunk (it is also every other language's fallback); another language's
 * catalog loads when it is first chosen (`loadCatalog`), and the interface switches once it has.
 */
import { useSyncExternalStore } from "react";
import en from "./en.json";

export const LOCALES = ["en", "it"] as const;
export type Locale = (typeof LOCALES)[number];

const CATALOGS: Partial<Record<Locale, Record<string, string>>> = { en };

const LOADERS: Record<Exclude<Locale, "en">, () => Promise<Record<string, string>>> = {
  it: async () => (await import("./it.json")).default,
};

const loading = new Map<Locale, Promise<void>>();

/** Fetches `locale`'s catalog once (English is always there). */
export function loadCatalog(locale: Locale): Promise<void> {
  if (CATALOGS[locale]) return Promise.resolve();
  let pending = loading.get(locale);
  if (!pending) {
    pending = LOADERS[locale as Exclude<Locale, "en">]().then((catalog) => {
      CATALOGS[locale] = catalog;
      merged.delete(locale);
    });
    pending.catch(() => loading.delete(locale));
    loading.set(locale, pending);
  }
  return pending;
}

/** The English catalog and its locale, for tests that render outside the app. */
export const locale: Locale = "en";
export const messages: Record<string, string> = en;

/**
 * The locale each interface language formats dates, times and numbers in (owner, 21 Nov 2026):
 * British English ("19 Nov 2026, 12:41"), as the catalog's spelling is, and Italian of Italy.
 * React Intl and React Aria take it, so every date follows the interface language.
 */
export const FORMAT_LOCALES: Record<Locale, string> = { en: "en-GB", it: "it-IT" };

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
  for (const listener of messageListeners) listener();
}

const messageListeners = new Set<() => void>();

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
  // English until the language's catalog has loaded (`apply` waits for it, so rarely seen).
  const catalog = CATALOGS[locale] ?? en;
  if (pluginCatalogs.size === 0) return catalog;
  let messages = merged.get(locale);
  if (!messages) {
    messages = { ...pluginMessagesOf(locale), ...catalog };
    merged.set(locale, messages);
  }
  return messages;
}

/** `messagesOf(locale)`, re-rendering when a catalog plugin adds its messages. */
export function useMessages(locale: Locale): Record<string, string> {
  return useSyncExternalStore(
    (listener) => {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    () => messagesOf(locale),
  );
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

/** The language chosen; `current`, the one shown, follows once its catalog has loaded. */
let wanted: Locale = initial();
let current: Locale = "en";
const listeners = new Set<() => void>();

function show(locale: Locale): void {
  if (globalThis.document) globalThis.document.documentElement.lang = locale;
  if (locale === current) return;
  current = locale;
  for (const listener of listeners) listener();
}

function apply(locale: Locale): void {
  wanted = locale;
  if (CATALOGS[locale]) {
    show(locale);
    return;
  }
  loadCatalog(locale)
    .then(() => {
      if (wanted === locale) show(locale);
    })
    // Offline or a stale build: stay in the language shown.
    .catch(() => {});
}
apply(wanted);

/** Resolves once the starting language's catalog is in: the app renders in it from the start. */
export function localeReady(): Promise<void> {
  return loadCatalog(wanted).then(
    () => show(wanted),
    () => {},
  );
}

/** The language chosen (the one shown, or about to be once its catalog has loaded). */
export function currentLocale(): Locale {
  return wanted;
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
    return wanted;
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
