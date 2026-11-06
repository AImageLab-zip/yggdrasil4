/**
 * The authoring kit of catalog plugins (`@yggdrasil/plugin-api/author`): what a plugin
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
  /**
   * The plugin package's own files (1.10.0): its bundled images, served from this origin and
   * checked against the package manifest's integrity before the plugin loaded. Hosts before
   * 1.10.0, and test hosts, may give none.
   */
  readonly files?: PluginFiles;
}

/**
 * The files of a catalog plugin's package beside its module (1.10.0), by their file name in the
 * package manifest's `files`. Message catalogs need no call: the host merges them into its own.
 */
export interface PluginFiles {
  /** The names of the package's images (`png`, `jpg`, `jpeg`, `webp`, `svg`). */
  readonly images: readonly string[];
  /**
   * The same-origin URL of image `name`, for an `<img src>` (the CSP allows images from the app's
   * origin only, never `data:` or `blob:` URLs); undefined for a name the package does not hold.
   * The host fetched it with its integrity before the plugin loaded.
   */
  readonly url: (name: string) => string | undefined;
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

/**
 * The same-origin URL of one of the package's images (1.10.0, `PluginHost.files`), or undefined
 * when the host gives no files or the package holds no image `name`: a plugin shows its own
 * fallback then (inline SVG, or nothing).
 */
export function fileUrl(name: string): string | undefined {
  return current?.files?.url(name);
}
