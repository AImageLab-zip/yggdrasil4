/**
 * Plugins from the installation's plugin catalog (WP-103, `docs/architecture.md` §36): third-party
 * modality plugins and annotation types a superadmin enabled. The app loads them once, before it
 * renders, into the same registry as the built-ins (`plugins.ts`).
 *
 * Each plugin is one ES module served from this origin (`script-src 'self'`; nothing is
 * evaluated from text). A `<link rel="modulepreload">` with the catalog's integrity fetches it,
 * so the browser refuses bytes that differ from what the superadmin enabled, and `import()` then
 * takes the module the preload put in the module map. Its default export, a `PluginFactory`,
 * gets the host (`pluginHost.ts`) and returns what the plugin registers, which must be exactly
 * what its package manifest declares. A plugin that fails any step is left out and reported in
 * the console's Plugins section; the app starts without it.
 */
import {
  apiCompatible,
  contributionProblems,
  type PluginContribution,
  type PluginRegistry,
  PluginRegistry as Registry,
} from "@yggdrasil/plugin-api";
import { api, type Schemas, unwrap } from "./api/client.ts";

export type InstalledPlugin = Schemas["InstalledPlugin"];

/** Why a plugin did not load. */
export type PluginFailure =
  /** Built against a plugin API this app does not offer. */
  | "api-version"
  /** The module's bytes did not match the integrity, or it could not be fetched. */
  | "integrity"
  /** The module did not evaluate, or its default export is no plugin factory. */
  | "module"
  /** It registered something other than its manifest declares, or a plugin the registry refused. */
  | "contract";

export type PluginLoad =
  | { readonly id: string; readonly status: "loaded" }
  | {
      readonly id: string;
      readonly status: "failed";
      readonly reason: PluginFailure;
      /** English detail for the console and the browser's console. */
      readonly detail: string;
    };

/** What the app's start did: the catalog plugins it tried, by entry ID, and whether the list
 * itself was read. */
export interface CatalogLoad {
  readonly listed: boolean;
  readonly plugins: ReadonlyMap<string, PluginLoad>;
}

let current: CatalogLoad = { listed: false, plugins: new Map() };

/** What this page's start loaded (the console shows it). */
export function catalogLoad(): CatalogLoad {
  return current;
}

const LIST_TIMEOUT_MS = 5000;
const MODULE_TIMEOUT_MS = 15_000;

class LoadError extends Error {
  constructor(
    readonly reason: PluginFailure,
    detail: string,
  ) {
    super(detail);
  }
}

function timeout<T>(promise: Promise<T>, ms: number, reason: PluginFailure): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new LoadError(reason, `no answer in ${ms} ms`)), ms),
    ),
  ]);
}

/** Fetches `url` into the module map, checked against `integrity` by the browser. */
function preload(url: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = url;
    link.integrity = integrity;
    link.addEventListener("load", () => resolve());
    link.addEventListener("error", () =>
      reject(new LoadError("integrity", "the module failed its integrity check or to load")),
    );
    document.head.append(link);
  });
}

function isFactory(value: unknown): value is (host: unknown) => PluginContribution {
  return typeof value === "function";
}

async function loadOne(
  plugin: InstalledPlugin,
  registry: PluginRegistry,
  host: () => Promise<unknown>,
): Promise<void> {
  if (!apiCompatible(plugin.apiVersion)) {
    throw new LoadError("api-version", `built for plugin API ${plugin.apiVersion}`);
  }
  const url = new URL(plugin.url, window.location.origin).href;
  await timeout(preload(url, plugin.integrity), MODULE_TIMEOUT_MS, "integrity");
  let contribution: PluginContribution;
  try {
    const module: { default?: unknown } = await import(/* @vite-ignore */ url);
    if (!isFactory(module.default)) throw new Error("the default export is not a function");
    contribution = module.default(await host());
  } catch (error) {
    throw new LoadError("module", error instanceof Error ? error.message : String(error));
  }
  const problems = contributionProblems(plugin.pluginId, plugin.provides, contribution);
  if (problems.length > 0) throw new LoadError("contract", problems.join("; "));
  // A scratch registry checks every plugin against the contract first, so a plugin registers
  // whole or not at all.
  const scratch = new Registry();
  try {
    for (const modality of contribution.modalities ?? []) scratch.registerModality(modality);
    for (const type of contribution.annotationTypes ?? []) scratch.registerAnnotationType(type);
    for (const modality of contribution.modalities ?? []) registry.registerModality(modality);
    for (const type of contribution.annotationTypes ?? []) registry.registerAnnotationType(type);
  } catch (error) {
    throw new LoadError("contract", error instanceof Error ? error.message : String(error));
  }
}

/**
 * Loads the enabled catalog plugins into `registry`, one after the other in the order they were
 * enabled. Never throws: failures are recorded (`catalogLoad`) and logged.
 */
export async function loadCatalogPlugins(registry: PluginRegistry): Promise<CatalogLoad> {
  let installed: InstalledPlugin[];
  try {
    installed = unwrap(
      await api.GET("/v1/plugins", { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) }),
    );
  } catch (error) {
    console.warn("The plugin catalog could not be read; starting without its plugins.", error);
    current = { listed: false, plugins: new Map() };
    return current;
  }
  const plugins = new Map<string, PluginLoad>();
  let host: Promise<unknown> | undefined;
  const getHost = () => {
    host ??= import("./pluginHost.ts").then((module) => module.pluginHost);
    return host;
  };
  for (const plugin of installed) {
    try {
      await loadOne(plugin, registry, getHost);
      plugins.set(plugin.id, { id: plugin.id, status: "loaded" });
    } catch (error) {
      const failure = error instanceof LoadError ? error : new LoadError("module", String(error));
      console.error(`Plugin ${plugin.pluginId} ${plugin.version} was not loaded:`, failure.message);
      plugins.set(plugin.id, {
        id: plugin.id,
        status: "failed",
        reason: failure.reason,
        detail: failure.message,
      });
    }
  }
  current = { listed: true, plugins };
  return current;
}
