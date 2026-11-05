/**
 * The English catalog (src/i18n/en.json) is extracted from the message descriptors in the source,
 * including the viewer shell's, the Cornerstone viewers' and the built-in plugins' sources, which
 * render inside the app. The Italian catalog (src/i18n/it.json) is translated by hand from
 * it, ID by ID.
 *
 *   node scripts/messages.ts extract   rewrite en.json; drop the IDs en.json no longer has from
 *                                      it.json, and list those it.json still lacks
 *   node scripts/messages.ts check     fail on missing or unused IDs, IDs without a namespace, a
 *                                      "Save" message (work autosaves: CLAUDE.md), and on
 *                                      an Italian catalog with a missing or stale ID, or a message
 *                                      whose arguments, plural and select cases or tags differ
 *                                      from the English, or that does not parse
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";

const root = fileURLToPath(new URL("..", import.meta.url));
const catalogPath = `${root}src/i18n/en.json`;
const translations = { it: `${root}src/i18n/it.json` } as const;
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
      // A catalog plugin, not built in: it carries its own catalogs (plugins/dental/src/i18n.ts).
      "--ignore",
      "../../plugins/dental/**",
      "--format",
      "simple",
      "--throws",
    ],
    { cwd: root, encoding: "utf8" },
  );
  const messages = JSON.parse(output) as Record<string, string>;
  return Object.fromEntries(Object.entries(messages).sort(([a], [b]) => a.localeCompare(b)));
}

function write(path: string, catalog: Record<string, string>): void {
  writeFileSync(path, `${JSON.stringify(catalog, null, 2)}\n`);
}

function read(path: string): Record<string, string> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
}

/**
 * What a translation must keep of a message: its arguments with their types and styles, its
 * select and plural cases (`=N` ones; a language has its own plural categories) and its tags.
 */
function shape(message: string): string {
  const parts = new Set<string>();
  const walk = (elements: MessageFormatElement[]) => {
    for (const element of elements) {
      if (element.type === TYPE.argument) parts.add(`arg ${element.value}`);
      else if (
        element.type === TYPE.number ||
        element.type === TYPE.date ||
        element.type === TYPE.time
      )
        parts.add(`${element.type} ${element.value} ${JSON.stringify(element.style ?? null)}`);
      else if (element.type === TYPE.select) {
        parts.add(`select ${element.value} ${Object.keys(element.options).sort().join(",")}`);
        for (const option of Object.values(element.options)) walk(option.value);
      } else if (element.type === TYPE.plural) {
        const exact = Object.keys(element.options).filter((key) => key.startsWith("="));
        parts.add(`plural ${element.value} ${element.pluralType} ${exact.sort().join(",")}`);
        for (const option of Object.values(element.options)) walk(option.value);
      } else if (element.type === TYPE.tag) {
        parts.add(`tag ${element.value}`);
        walk(element.children);
      }
    }
  };
  walk(parse(message));
  return [...parts].sort().join(" | ");
}

function parses(message: string): string | undefined {
  try {
    parse(message);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function translationProblems(
  language: string,
  english: Record<string, string>,
  translated: Record<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [id, source] of Object.entries(english)) {
    const text = translated[id];
    if (text === undefined) {
      problems.push(`missing from ${language}.json: ${id}`);
      continue;
    }
    const error = parses(text);
    if (error) problems.push(`does not parse in ${language}.json (${error}): ${id}`);
    else if (!parses(source) && shape(text) !== shape(source))
      problems.push(`arguments or cases differ from en.json in ${language}.json: ${id}`);
  }
  for (const id of Object.keys(translated))
    if (!(id in english)) problems.push(`stale in ${language}.json (no longer in en.json): ${id}`);
  return problems;
}

const command = process.argv[2];
const extracted = extract();

if (command === "extract") {
  write(catalogPath, extracted);
  for (const [language, path] of Object.entries(translations)) {
    const translated = read(path);
    const kept = Object.fromEntries(
      Object.keys(extracted)
        .filter((id) => id in translated)
        .map((id) => [id, translated[id] as string]),
    );
    write(path, kept);
    const missing = Object.keys(extracted).filter((id) => !(id in translated));
    if (missing.length > 0)
      console.warn(
        `Translate into ${language}.json:\n${missing.map((id) => `  ${id}`).join("\n")}`,
      );
  }
} else if (command === "check") {
  const catalog = read(catalogPath);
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
    ...Object.entries(extracted).flatMap(([id, text]) => {
      const error = parses(text);
      return error ? [`does not parse (${error}): ${id}`] : [];
    }),
    ...Object.entries(translations).flatMap(([language, path]) =>
      translationProblems(language, extracted, read(path)),
    ),
  ];
  if (problems.length > 0) {
    console.error(
      `${problems.join("\n")}\n\nRun \`pnpm --filter @yggdrasil/web messages\`, then translate what it lists into src/i18n/it.json.`,
    );
    process.exit(1);
  }
} else {
  console.error("usage: node scripts/messages.ts extract|check");
  process.exit(2);
}
