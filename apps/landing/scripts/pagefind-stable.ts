/**
 * Pagefind writes `pagefind-entry.json` with its languages in hash-map order, which changes from
 * one build to the next once the site has two languages (WP-80). Sort them, so the image build
 * stays reproducible (`deploy/reproducible.sh`).
 *
 *   node scripts/pagefind-stable.ts [dist]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const path = join(process.argv[2] ?? "dist", "pagefind", "pagefind-entry.json");
const entry = JSON.parse(readFileSync(path, "utf8")) as { languages?: Record<string, unknown> };
if (entry.languages) {
  entry.languages = Object.fromEntries(
    Object.entries(entry.languages).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
writeFileSync(path, JSON.stringify(entry));
