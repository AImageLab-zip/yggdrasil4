import { useSyncExternalStore } from "react";

/** The phone layout: below Tailwind's `md` breakpoint. */
export const COMPACT_QUERY = "(max-width: 47.99rem)";

/** Whether a media query matches, kept current. False where `matchMedia` does not exist. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
}
