/**
 * The app's theme (spec §17): the system's (`prefers-color-scheme`), or light or dark as chosen
 * in the account menu. The choice is kept per browser in localStorage and applied as `data-theme`
 * on <html>, which the design tokens follow; "system" removes it. `main.tsx` applies it before the
 * first render (the CSP allows no inline script in index.html).
 */
import { useSyncExternalStore } from "react";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

const KEY = "ygg-theme";
const listeners = new Set<() => void>();

const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

/** This browser's choice; "system" when none, or when storage is refused. */
export function storedTheme(): Theme {
  try {
    const value = globalThis.localStorage?.getItem(KEY);
    return isTheme(value) ? value : "system";
  } catch {
    return "system";
  }
}

/** Sets `data-theme` on <html> for `theme` ("system": none, the media query decides). */
export function applyTheme(theme: Theme = storedTheme()): void {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

/** Keeps and applies `theme`. */
export function chooseTheme(theme: Theme): void {
  try {
    if (theme === "system") globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, theme);
  } catch {
    // Storage refused (a private window): the choice lasts as long as the page.
  }
  current = theme;
  applyTheme(theme);
  for (const listener of listeners) listener();
}

let current: Theme | undefined;

// Another tab's choice applies here too.
globalThis.addEventListener?.("storage", (event: StorageEvent) => {
  if (event.key !== KEY && event.key !== null) return;
  current = storedTheme();
  applyTheme(current);
  for (const listener of listeners) listener();
});

/** The theme chosen in this browser, following changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (current ??= storedTheme()),
  );
}
