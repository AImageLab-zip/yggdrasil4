/**
 * RTL readiness (WP-80): the interface lays text out with logical CSS (`ms-`, `pe-`, `start-`,
 * `border-s`, `text-start`, `margin-inline-start`, `inset-inline-end`), so a right-to-left
 * language would mirror it without a rewrite. This check, part of `make lint`, fails on a
 * physical left/right Tailwind class or CSS property in the web app, the UI kit, the viewers,
 * the built-in plugins and the landing site.
 *
 * Some things are physical by nature, such as an image's orientation markers (the patient's
 * left is on the image's right whatever the language): end such a line with the comment
 * `rtl: physical`.
 *
 *   node scripts/check-rtl.ts     # exit 1 on a problem
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIRS = ["apps/web/src", "apps/landing/src", "packages", "plugins"];
const EXTENSIONS = new Set([".ts", ".tsx", ".astro", ".css"]);
const SKIP =
  /(^|\/)(node_modules|dist|tests?|__snapshots__)(\/|$)|\.test\.|\.d\.ts$|schema\.d\.ts$/;

/** Tailwind utilities with a physical side, as a class token (`ml-2`, `hover:pr-4`, `-left-1`). */
const CLASS =
  /(?<=^|[\s"'`:])-?(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-(?:\d|px|auto|full|\[|\()|(?<=^|[\s"'`:])(?:text-left|text-right|float-left|float-right|border-l|border-r|rounded-l|rounded-r)(?=$|[\s"'`])/;
/** CSS declarations with a physical side. */
const PROPERTY =
  /(?:^|[\s;{])(?:margin-left|margin-right|padding-left|padding-right|border-left|border-right|left|right)\s*:|text-align\s*:\s*(?:left|right)|float\s*:\s*(?:left|right)/;
const ALLOW = /rtl: physical/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (SKIP.test(relative(ROOT, path))) continue;
    if (statSync(path).isDirectory()) yield* files(path);
    else if (EXTENSIONS.has(extname(name))) yield path;
  }
}

export function checkText(name: string, text: string): string[] {
  const css = name.endsWith(".css") || name.endsWith(".astro");
  return text.split("\n").flatMap((line, index) => {
    if (ALLOW.test(line)) return [];
    const physical = CLASS.test(line) || (css && PROPERTY.test(line));
    return physical ? [`${name}:${index + 1}: ${line.trim()}`] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = DIRS.flatMap((dir) =>
    [...files(join(ROOT, dir))].flatMap((path) =>
      checkText(relative(ROOT, path), readFileSync(path, "utf8")),
    ),
  );
  if (problems.length > 0) {
    console.error(
      `${problems.join("\n")}\n\nUse logical CSS (ms-/me-/ps-/pe-/start-/end-/border-s/text-start, margin-inline-start, inset-inline-end), or end the line with "rtl: physical" when the side is physical by nature.`,
    );
    process.exit(1);
  }
}
