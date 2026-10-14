/**
 * Writes the package manifest `dist/yggdrasil-plugin.json`: `src/manifest.json` with the
 * Subresource Integrity of the built module (`sha384-…`), which the catalog and browsers check.
 * The two files in `dist/` are the plugin package a superadmin adds in the console.
 *
 *   node scripts/package.ts
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("src/manifest.json", root), "utf8"));
const module = readFileSync(new URL(`dist/${manifest.module}`, root));
manifest.integrity = `sha384-${createHash("sha384").update(module).digest("base64")}`;
writeFileSync(
  new URL("dist/yggdrasil-plugin.json", root),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(`dist/yggdrasil-plugin.json: ${manifest.id} ${manifest.version} ${manifest.integrity}`);
