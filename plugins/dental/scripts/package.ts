/**
 * Writes the plugin package beside the built module in `dist/`: the message catalogs
 * (`messages.en.json`, `messages.it.json`, from `src/messages.ts`), the images of `files/`, and
 * the package manifest `dist/yggdrasil-plugin.json`: `src/manifest.json` with the Subresource
 * Integrity of the module and of each file (`sha384-…`), which the catalog and browsers check,
 * and the catalog of each language (plugin API 1.10.0, contracts 1.52.0). Every file in `dist/`
 * is the package a superadmin adds in the console, picked together.
 *
 *   node scripts/package.ts
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { EN, IT } from "../src/messages.ts";

const root = new URL("../", import.meta.url);
const integrity = (bytes: Uint8Array) =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
const write = (name: string, bytes: Uint8Array | string) => {
  writeFileSync(new URL(`dist/${name}`, root), bytes);
  return { name, integrity: integrity(typeof bytes === "string" ? Buffer.from(bytes) : bytes) };
};

const manifest = JSON.parse(readFileSync(new URL("src/manifest.json", root), "utf8"));
const module = readFileSync(new URL(`dist/${manifest.module}`, root));
manifest.integrity = integrity(module);

const catalogs = { en: EN, it: IT };
const files = [
  ...Object.entries(catalogs).map(([language, catalog]) =>
    write(`messages.${language}.json`, `${JSON.stringify(catalog, null, 2)}\n`),
  ),
  ...readdirSync(new URL("files/", root))
    .sort()
    .map((name) => write(name, readFileSync(new URL(`files/${name}`, root)))),
];
manifest.files = files;
manifest.messages = Object.fromEntries(
  Object.keys(catalogs).map((language) => [language, `messages.${language}.json`]),
);
writeFileSync(
  new URL("dist/yggdrasil-plugin.json", root),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(`dist/yggdrasil-plugin.json: ${manifest.id} ${manifest.version} ${manifest.integrity}`);
for (const file of files) console.log(`dist/${file.name}: ${file.integrity}`);
