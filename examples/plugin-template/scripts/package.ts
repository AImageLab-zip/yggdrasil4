/**
 * Writes the plugin package beside the built module in `dist/`: the message catalogs
 * (`messages.en.json`, `messages.it.json`, from `src/messages.ts`) and the package manifest
 * `dist/yggdrasil-plugin.json`: `src/manifest.json` with the Subresource Integrity (`sha384-…`)
 * of the module and of each catalog, which the catalog and browsers check, and the catalog of each
 * language (plugin API 1.10.0). Every file in `dist/` is the plugin package a superadmin adds in
 * the console, picked together.
 *
 *   node scripts/package.ts
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { EN, IT } from "../src/messages.ts";

const root = new URL("../", import.meta.url);
const integrity = (bytes: Uint8Array) =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

const manifest = JSON.parse(readFileSync(new URL("src/manifest.json", root), "utf8"));
const module = readFileSync(new URL(`dist/${manifest.module}`, root));
manifest.integrity = integrity(module);

const catalogs = { en: EN, it: IT };
manifest.files = Object.entries(catalogs).map(([language, catalog]) => {
  const name = `messages.${language}.json`;
  const bytes = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(new URL(`dist/${name}`, root), bytes);
  return { name, integrity: integrity(bytes) };
});
manifest.messages = Object.fromEntries(
  Object.keys(catalogs).map((language) => [language, `messages.${language}.json`]),
);
writeFileSync(
  new URL("dist/yggdrasil-plugin.json", root),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(`dist/yggdrasil-plugin.json: ${manifest.id} ${manifest.version} ${manifest.integrity}`);
