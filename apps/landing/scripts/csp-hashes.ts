/**
 * The CSP `script-src` hashes of every inline script in the built site (Starlight's theme and
 * navigation scripts), so the reverse proxy allows exactly those (deploy/caddy/site.caddy) and no
 * other inline script. Prints them on one line.
 *
 *   node scripts/csp-hashes.ts [dist]
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });
}

export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)].map(
    ([, body]) =>
      `'sha256-${createHash("sha256")
        .update(body ?? "", "utf8")
        .digest("base64")}'`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? fileURLToPath(new URL("../dist", import.meta.url));
  const hashes = new Set<string>();
  for (const page of pages(dist).sort()) {
    for (const hash of inlineScriptHashes(readFileSync(page, "utf8"))) hashes.add(hash);
  }
  console.log([...hashes].sort().join(" "));
}
