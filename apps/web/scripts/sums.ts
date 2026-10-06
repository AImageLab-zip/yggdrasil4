/**
 * The build check behind `SHA256SUMS` (review finding L8, WP-45). Subresource Integrity covers
 * only what the page itself loads (`scripts/sri.ts`): workers, the modules they import and the
 * `.wasm` codecs they fetch carry no integrity, because browsers offer none for them. What
 * covers those is the list of every file's SHA-256 that the web image keeps
 * (`/etc/caddy/app-SHA256SUMS`, `deploy/docker/web.Dockerfile`) and each release publishes,
 * together with the reproducible build that lets anyone recompute it. So the list must not miss
 * one: this check fails unless every JavaScript and WebAssembly file of the build is listed with
 * its hash, and every `.wasm` file a script names exists in the build.
 *
 *   node scripts/sums.ts <dist> <SHA256SUMS>     # exit 1 on a problem
 *
 * `SHA256SUMS` is `sha256sum` output for the files of `dist` (`<hex>  ./assets/x.js`), written
 * by the Dockerfile with coreutils, so this check does not grade its own output.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Path (`assets/x.js`, relative to the build) → lowercase hex SHA-256. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^([0-9a-f]{64}) [ *](?:\.\/)?(.+)$/.exec(line);
    if (!match) throw new Error(`SHA256SUMS: unreadable line ${JSON.stringify(line)}`);
    const [, hash = "", path = ""] = match;
    sums.set(path, hash);
  }
  return sums;
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const CHECKED = /\.(m?js|wasm)$/;
/** `.wasm` file names in a script: Vite's emitted URLs (`/assets/name-hash.wasm`). */
const WASM_URL = /[\w./-]+\.wasm\b/g;

/** Every problem with `sumsText` as the list of `dist`'s scripts and WebAssembly. */
export function checkSums(dist: string, sumsText: string): string[] {
  const sums = parseSums(sumsText);
  const problems: string[] = [];
  const paths = files(dist).map((file) => relative(dist, file).split(sep).join("/"));
  const present = new Set(paths);
  let checked = 0;
  for (const path of paths.filter((name) => CHECKED.test(name)).sort()) {
    checked += 1;
    const bytes = readFileSync(join(dist, path));
    const listed = sums.get(path);
    if (listed === undefined) {
      problems.push(`${path} is not listed in SHA256SUMS`);
    } else if (listed !== createHash("sha256").update(bytes).digest("hex")) {
      problems.push(`${path} does not match its SHA256SUMS entry`);
    }
    if (path.endsWith(".wasm")) continue;
    for (const [url] of bytes.toString("utf8").matchAll(WASM_URL)) {
      const name = url.replace(/^\.?\//, "");
      if (name.startsWith("assets/") && !present.has(name)) {
        problems.push(`${path} names ${url}, which is not in the build`);
      }
    }
  }
  if (checked === 0) problems.push(`${dist} has no JavaScript or WebAssembly files`);
  return problems;
}

function main(dist: string, sumsPath: string): void {
  const problems = checkSums(dist, readFileSync(sumsPath, "utf8"));
  for (const problem of problems) console.error(`sums: ${problem}`);
  if (problems.length > 0) process.exit(1);
  const count = files(dist).filter((file) => CHECKED.test(file)).length;
  console.log(`sums: ${count} scripts and WebAssembly files listed in ${sumsPath}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dist, sums] = process.argv.slice(2);
  if (!dist || !sums) throw new Error("usage: node scripts/sums.ts <dist> <SHA256SUMS>");
  main(dist, sums);
}
