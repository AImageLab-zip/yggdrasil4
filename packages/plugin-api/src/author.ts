/**
 * The authoring kit of catalog plugins (`@yggdrasil/plugin-api/author`, WP-103): what a plugin
 * bundles into its own module. It imports no runtime code, so a plugin's bundle stays small; the
 * app's libraries come from the host.
 *
 * ```tsx
 * import { definePlugin, host } from "@yggdrasil/plugin-api/author";
 * export default definePlugin((h) => ({ annotationTypes: [rating(h)] }));
 * function Stars() { const { useState } = host().react; … }
 * ```
 */
import type * as Ui from "@yggdrasil/ui";
import type * as React from "react";
import type * as JsxRuntime from "react/jsx-runtime";
import type * as ReactIntl from "react-intl";
import type { PluginContribution } from "./host.ts";

/** The runtime exports of `@yggdrasil/plugin-api` the host passes on (`host.api`). */
export type PluginApiRuntime = Omit<typeof import("./index.ts"), "PLUGIN_API_VERSION">;

/** What the app gives a plugin's factory. Everything is the app's own instance. */
export interface PluginHost {
  /** The app's `PLUGIN_API_VERSION`. */
  readonly apiVersion: string;
  /** React (hooks, `createElement`, `Fragment`). */
  readonly react: typeof React;
  /** The automatic JSX runtime (`jsx`, `jsxs`, `Fragment`), for plugins compiled to it. */
  readonly jsxRuntime: typeof JsxRuntime;
  /** React Intl (`useIntl`, `FormattedMessage`, `defineMessages`). */
  readonly intl: typeof ReactIntl;
  /** The design system (`@yggdrasil/ui`): React Aria components styled like the app. */
  readonly ui: typeof Ui;
  /** The plugin API's runtime: `ShowIf`, `validatePayload`, consensus helpers, `schemaCheck`… */
  readonly api: PluginApiRuntime;
}

/** A catalog plugin's default export. */
export type PluginFactory = (host: PluginHost) => PluginContribution;

let current: PluginHost | undefined;

/**
 * A plugin's default export: `setup` gets the host when the app loads the plugin, and returns
 * what the plugin registers. The host is then also available from `host()`, for components and
 * the plugin's JSX (`jsxImportSource: "@yggdrasil/plugin-api"`).
 */
export function definePlugin(setup: (host: PluginHost) => PluginContribution): PluginFactory {
  return (given) => {
    current = given;
    return setup(given);
  };
}

/** The host this plugin was loaded with; throws before `definePlugin`'s factory ran. */
export function host(): PluginHost {
  if (!current) throw new Error("The plugin has not been loaded by a host yet");
  return current;
}
