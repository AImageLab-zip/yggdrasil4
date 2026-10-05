/** What the generated tours need from the app: names as shown, lists in the reader's language. */
import { useMemo } from "react";
import { useIntl } from "react-intl";
import { registry } from "../plugins.ts";
import type { GenerateOptions } from "./generate.ts";

/**
 * The options of `workspaceTour` and `uploadTour` but the manifest: the built-in registry, names
 * of an opened manifest (encrypted text that could not be opened is left out) and lists joined
 * as the locale joins them.
 */
export function useTourOptions(): Omit<GenerateOptions, "manifest"> {
  const intl = useIntl();
  return useMemo(
    () => ({
      registry,
      text: (value) => (typeof value === "string" ? value : ""),
      list: (items) => intl.formatList(items, { type: "conjunction" }),
    }),
    [intl],
  );
}
