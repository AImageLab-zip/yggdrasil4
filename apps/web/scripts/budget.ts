/**
 * The first screen's budget (audit X-49): the scripts and stylesheets `index.html` names (the
 * entry, its module preloads and its CSS), gzipped, stay under 300 kB. Fonts and the API's
 * answers are not counted. Run after `vite build`:
 *
 *   node scripts/budget.ts [dist]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const BUDGET_BYTES = 300 * 1024;

const ENTRY_FILE = /<(?:script|link)\b[^>]*?\s(?:src|href)="\/([^"]+\.(?:js|css))"/g;

/** The local scripts and stylesheets an `index.html` names, in order, each once. */
export function entryFiles(html: string): string[] {
  return [...new Set([...html.matchAll(ENTRY_FILE)].map((match) => match[1] ?? ""))];
}

/** Each file's gzipped size, and their total. */
export function measure(
  files: readonly string[],
  read: (file: string) => Uint8Array,
): { sizes: Map<string, number>; total: number } {
  const sizes = new Map(files.map((file) => [file, gzipSync(read(file), { level: 9 }).length]));
  return { sizes, total: [...sizes.values()].reduce((sum, size) => sum + size, 0) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? "dist";
  const files = entryFiles(readFileSync(join(dist, "index.html"), "utf8"));
  const { sizes, total } = measure(files, (file) => readFileSync(join(dist, file)));
  const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;
  for (const [file, size] of [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`${kb(size).padStart(9)}  ${file}`);
  }
  console.log(`${files.length} files, ${kb(total)} gzipped (budget ${kb(BUDGET_BYTES)})`);
  if (total > BUDGET_BYTES) process.exitCode = 1;
}
