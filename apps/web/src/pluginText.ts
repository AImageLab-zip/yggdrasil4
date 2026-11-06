/**
 * What the app shows for a plugin, in the interface's language (plugin API 1.10.0): a type's
 * name, a modality descriptor's name, description and format names, de-identification choices,
 * upload refusals. A plugin names the catalog ID of each English text; built-in plugins name IDs
 * of the app's catalogs, catalog plugins IDs of the catalogs their package ships, which the
 * loader merged into the app's (`catalogPlugins.ts`). A text without an ID, or whose ID no catalog
 * holds, shows in English.
 */
import type {
  AnnotationTypePlugin,
  DeidChoice,
  ModalityPlugin,
  PluginMessage,
} from "@yggdrasil/plugin-api";
import type { IntlShape } from "react-intl";

/** `english`, translated by catalog message `id` when the plugin names one. */
export function pluginText(intl: IntlShape, id: string | undefined, english: string): string {
  if (id === undefined) return english;
  // A descriptor built at runtime: the plugin's catalog holds the message under this ID.
  const descriptor = { id, defaultMessage: english };
  return intl.formatMessage(descriptor);
}

/** A plugin's message with its values, in the interface's language. */
export function pluginMessage(intl: IntlShape, message: PluginMessage): string {
  const descriptor = { id: message.id, defaultMessage: message.defaultMessage };
  return intl.formatMessage(descriptor, message.values);
}

/** An annotation type's name. */
export function typeName(
  intl: IntlShape,
  type: Pick<AnnotationTypePlugin, "name" | "nameId">,
): string {
  return pluginText(intl, type.nameId, type.name);
}

/** A modality plugin's name. */
export function modalityName(intl: IntlShape, plugin: ModalityPlugin): string {
  return pluginText(intl, plugin.messageIds?.name, plugin.descriptor.name);
}

/** A modality plugin's description, if it has one. */
export function modalityDescription(intl: IntlShape, plugin: ModalityPlugin): string | undefined {
  const { description } = plugin.descriptor;
  return description === undefined
    ? undefined
    : pluginText(intl, plugin.messageIds?.description, description);
}

/** The name of a format of a modality plugin. */
export function formatName(
  intl: IntlShape,
  plugin: ModalityPlugin,
  format: { readonly id: string; readonly name: string },
): string {
  return pluginText(intl, plugin.messageIds?.formats?.[format.id], format.name);
}

/** A de-identification profile's or option's name. */
export function deidName(intl: IntlShape, choice: DeidChoice): string {
  return pluginText(intl, choice.nameId, choice.name);
}

/** A de-identification profile's or option's description. */
export function deidDescription(intl: IntlShape, choice: DeidChoice): string {
  return pluginText(intl, choice.descriptionId, choice.description);
}
