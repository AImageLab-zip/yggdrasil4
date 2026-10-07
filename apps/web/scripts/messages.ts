/**
 * The English catalog (src/i18n/en.json) is extracted from the message descriptors in the source,
 * including the viewer shell's, the Cornerstone viewers' and the built-in plugins' sources, which
 * render inside the app.
 *
 *   node scripts/messages.ts extract   rewrite the catalog
 *   node scripts/messages.ts check     fail on missing or unused IDs, IDs without a namespace, or
 *                                      a "Save" message (work autosaves: CLAUDE.md, WP-52)
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const catalogPath = `${root}src/i18n/en.json`;
/** Explicit, namespaced IDs only: `signIn.codeLabel`. Generated hash IDs fail. */
/**
 * Work autosaves (CLAUDE.md's invariant): a message that reads "Save" is a Save button. Submit,
 * conflict choices and named actions ("Save quotas") are not plain saves.
 */
const SAVE = /^\s*save\s*$/i;
const ID_PATTERN = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;

function extract(): Record<string, string> {
  const output = execFileSync(
    "pnpm",
    [
      "exec",
      "formatjs",
      "extract",
      "src/**/*.{ts,tsx}",
      "../../packages/viewer-shell/src/**/*.{ts,tsx}",
      "../../packages/cornerstone/src/**/*.{ts,tsx}",
      "../../plugins/*/src/**/*.{ts,tsx}",
      "--ignore",
      "src/**/*.test.{ts,tsx}",
      "--ignore",
      "src/**/*.d.ts",
      "--format",
      "simple",
      "--throws",
    ],
    { cwd: root, encoding: "utf8" },
  );
  const messages = JSON.parse(output) as Record<string, string>;
  return Object.fromEntries(Object.entries(messages).sort(([a], [b]) => a.localeCompare(b)));
}

const command = process.argv[2];
const extracted = extract();

if (command === "extract") {
  writeFileSync(catalogPath, `${JSON.stringify(extracted, null, 2)}\n`);
} else if (command === "check") {
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, string>;
  const problems = [
    ...Object.keys(extracted)
      .filter((id) => !ID_PATTERN.test(id))
      .map((id) => `bad ID (use an explicit namespaced id): ${id}`),
    ...Object.keys(extracted)
      .filter((id) => !(id in catalog))
      .map((id) => `missing from en.json: ${id}`),
    ...Object.keys(catalog)
      .filter((id) => !(id in extracted))
      .map((id) => `unused in en.json: ${id}`),
    ...Object.entries(extracted)
      .filter(([, text]) => SAVE.test(text))
      .map(([id]) => `a Save button (work autosaves; CLAUDE.md): ${id}`),
    ...Object.keys(extracted)
      .filter((id) => id in catalog && catalog[id] !== extracted[id])
      .map((id) => `out of date in en.json: ${id}`),
  ];
  if (problems.length > 0) {
    console.error(`${problems.join("\n")}\n\nRun \`pnpm --filter @yggdrasil/web messages\`.`);
    process.exit(1);
  }
} else {
  console.error("usage: node scripts/messages.ts extract|check");
  process.exit(2);
}
