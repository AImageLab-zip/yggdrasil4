/**
 * The plugin's texts in the app's language. Its catalogs (`messages.ts`) ship in the package as
 * `messages.en.json` and `messages.it.json` (plugin API 1.10.0), and the app merges the one of
 * its language into its own React Intl: the plugin formats its messages with the app's
 * (`host().intl.useIntl()`), and the app translates what it shows for the plugin (type names,
 * the descriptor, the de-identification choices, upload refusals) by the IDs the plugin names.
 * A message no catalog holds shows its English text.
 */
import { host } from "@yggdrasil/plugin-api/author";
import type { IntlShape } from "react-intl";
import type { Message } from "./messages.ts";

export { EN, IT, type Message, messages, PACKAGE_ID } from "./messages.ts";

export type Translate = (
  message: Message,
  values?: Readonly<Record<string, string | number>>,
) => string;

/** Formats the plugin's messages in the app's language (a hook: it reads the app's React Intl). */
export function useT(): { t: Translate; intl: IntlShape } {
  const intl = host().intl.useIntl();
  return { t: (message, values) => intl.formatMessage(message, values), intl };
}
