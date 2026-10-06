/**
 * Subresource Integrity for the production build (spec §8 honest limits; WP-36), run after
 * `vite build` by `pnpm build`:
 *
 * - every script, stylesheet and module preload `index.html` names gets an `integrity` hash;
 * - an import map lists the hash of every JavaScript file of the build, so the chunks the app
 *   imports later (lazy routes, the viewers) are checked too, in browsers that support import map
 *   integrity;
 * - `<dist>/.csp-script-hashes` holds the CSP source expression of that inline import map, which
 *   the reverse proxy adds to `script-src` (deploy/caddy). Nothing else on the page is inline.
 *
 * Not covered (review finding L8): workers, the modules they import and the `.wasm` codecs they
 * fetch. Browsers check no integrity for a worker's script (`new Worker(url)` takes none, and
 * workers do not see the document's import map), and a hash inside an unchecked worker would
 * prove nothing. Checked chunks name their URLs, but nothing in the browser checks the bytes
 * served there: `SHA256SUMS` and the reproducible build are the check (`scripts/sums.ts`).
 *
 *   node scripts/sri.ts [dist]
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const CSP_HASHES_FILE = ".csp-script-hashes";

export function sri(bytes: Uint8Array | string): string {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}

/** The CSP source expression allowing one inline script with exactly this text. */
export function cspHash(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
}

const ASSET_TAG = /<(script|link)\b([^>]*?)\s(src|href)="(\/[^"]+)"([^>]*)>/g;

/**
 * `html` with integrity attributes on its local scripts, stylesheets and module preloads, and an
 * import map of `integrity` (URL path → hash) before its first script; returns the map's CSP hash
 * too. `read` gives the bytes of a path of the build (`/assets/x.js`).
 */
export function addIntegrity(
  html: string,
  integrity: Record<string, string>,
  read: (path: string) => Uint8Array,
): { html: string; scriptHash: string } {
  if (html.includes('type="importmap"')) throw new Error("index.html already has an import map");
  const tagged = html.replace(
    ASSET_TAG,
    (tag, name: string, before: string, attribute: string, path: string, after: string) => {
      const rel = /\brel="([^"]+)"/.exec(tag)?.[1];
      if (name === "link" && rel !== "stylesheet" && rel !== "modulepreload") return tag;
      if (tag.includes("integrity=")) throw new Error(`${path} already has an integrity hash`);
      return `<${name}${before} ${attribute}="${path}" integrity="${sri(read(path))}"${after}>`;
    },
  );
  const map = JSON.stringify({ integrity });
  const first = tagged.search(/<script\b|<link\b[^>]*\brel="modulepreload"/);
  if (first < 0) throw new Error("index.html has no script");
  return {
    html: `${tagged.slice(0, first)}<script type="importmap">${map}</script>\n    ${tagged.slice(first)}`,
    scriptHash: cspHash(map),
  };
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

function main(dist: string): void {
  const integrity: Record<string, string> = {};
  for (const file of files(dist).sort()) {
    if (!file.endsWith(".js")) continue;
    integrity[`/${relative(dist, file).split(sep).join("/")}`] = sri(readFileSync(file));
  }
  const page = join(dist, "index.html");
  const { html, scriptHash } = addIntegrity(readFileSync(page, "utf8"), integrity, (path) =>
    readFileSync(join(dist, path)),
  );
  writeFileSync(page, html);
  writeFileSync(join(dist, CSP_HASHES_FILE), `${scriptHash}\n`);
  console.log(`sri: ${Object.keys(integrity).length} scripts hashed; import map ${scriptHash}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2] ?? fileURLToPath(new URL("../dist", import.meta.url)));
}
