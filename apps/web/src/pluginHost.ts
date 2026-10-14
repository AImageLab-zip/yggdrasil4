/**
 * The host the catalog's plugins get (WP-103, `PluginHost` in `@yggdrasil/plugin-api/author`): this app's
 * own React, JSX runtime, React Intl, design system and plugin API runtime, so a plugin's
 * components share the app's React and contexts. Imported only when a catalog plugin loads.
 */
import * as api from "@yggdrasil/plugin-api";
import { PLUGIN_API_VERSION } from "@yggdrasil/plugin-api";
import type { PluginHost } from "@yggdrasil/plugin-api/author";
import * as ui from "@yggdrasil/ui";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as intl from "react-intl";

export const pluginHost: PluginHost = Object.freeze({
  apiVersion: PLUGIN_API_VERSION,
  react,
  jsxRuntime,
  intl,
  ui,
  api,
});
