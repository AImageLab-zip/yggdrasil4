/**
 * Pseudonyms generated from a project's pattern (manifest `settings.pseudonymPattern`, spec §4,
 * §7 step 6): literal text, the site's code `{site}` and a counter `{n}` or `{n:W}` (zero-padded
 * to W digits). The pattern is project configuration, never patient data; the counter continues
 * after the highest one the pseudonyms already in use have, so a code is never given twice.
 */

/** The pattern a project without `settings.pseudonymPattern` uses. */
export const DEFAULT_PSEUDONYM_PATTERN = "{site}-{n:4}";

/** The longest site code `{site}` gives. */
const SITE_CODE_LENGTH = 16;

/** One piece of a parsed pattern. */
export type PatternPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "site" }
  | { readonly kind: "counter"; readonly width: number };

/**
 * Why a pattern is refused: `counter`, not exactly one `{n}`; `token`, a brace that starts no
 * known token; `characters`, a character DICOM refuses in a Patient ID (`\`, `^`, `=`, controls)
 * or a space at either end; `length`, longer than 64 characters.
 */
export type PatternProblem = "counter" | "token" | "characters" | "length";

const TOKEN = /\{site\}|\{n(?::([1-9]))?\}/y;
const REFUSED = /[\\^=\p{Cc}]/u;

/** The parts of `pattern`, or why it is refused. */
export function parsePattern(pattern: string): PatternPart[] | PatternProblem {
  if (pattern.length > 64) return "length";
  if (pattern.trim() !== pattern || REFUSED.test(pattern)) return "characters";
  const parts: PatternPart[] = [];
  let text = "";
  let at = 0;
  while (at < pattern.length) {
    const char = pattern[at] ?? "";
    if (char === "{") {
      TOKEN.lastIndex = at;
      const token = TOKEN.exec(pattern);
      if (!token) return "token";
      if (text) parts.push({ kind: "text", text });
      text = "";
      parts.push(
        token[0] === "{site}"
          ? { kind: "site" }
          : { kind: "counter", width: Number(token[1] ?? "1") },
      );
      at += token[0].length;
      continue;
    }
    if (char === "}") return "token";
    text += char;
    at++;
  }
  if (text) parts.push({ kind: "text", text });
  return parts.filter((part) => part.kind === "counter").length === 1 ? parts : "counter";
}

/**
 * A site's code for `{site}`: its name in Latin letters and digits, upper case, without accents,
 * spaces or punctuation, at most 16 characters ("Policlinico di Modena" gives
 * `POLICLINICODIMOD`); `SITE` when the name has none of those.
 */
export function siteCode(name: string): string {
  const code = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, SITE_CODE_LENGTH);
  return code || "SITE";
}

/** The pseudonym the parts give for this site code and counter. */
function render(parts: readonly PatternPart[], site: string, n: number): string {
  return parts
    .map((part) =>
      part.kind === "text"
        ? part.text
        : part.kind === "site"
          ? site
          : String(n).padStart(part.width, "0"),
    )
    .join("");
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A generator of the pattern's next pseudonyms for a site, after the highest counter of the
 * pseudonyms in `used` that the pattern gives for that site, skipping any in `used`. Undefined
 * when the pattern is refused (`parsePattern`).
 */
export function pseudonymGenerator(
  pattern: string,
  siteName: string,
  used: Iterable<string>,
): (() => string) | undefined {
  const parts = parsePattern(pattern);
  if (typeof parts === "string") return undefined;
  const site = siteCode(siteName);
  const shape = new RegExp(
    `^${parts
      .map((part) =>
        part.kind === "text" ? literal(part.text) : part.kind === "site" ? literal(site) : "(\\d+)",
      )
      .join("")}$`,
  );
  const taken = new Set<string>();
  let highest = 0;
  for (const pseudonym of used) {
    const key = pseudonym.trim();
    taken.add(key);
    const counter = shape.exec(key)?.[1];
    if (counter !== undefined) highest = Math.max(highest, Number(counter));
  }
  let n = highest;
  return () => {
    let candidate: string;
    do candidate = render(parts, site, ++n);
    while (taken.has(candidate));
    taken.add(candidate);
    return candidate;
  };
}

/** What the pattern gives first for a site with no pseudonyms yet (the wizard's preview). */
export function previewPseudonym(pattern: string, siteName: string): string | undefined {
  return pseudonymGenerator(pattern, siteName, [])?.();
}
