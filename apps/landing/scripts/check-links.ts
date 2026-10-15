/**
 * Link checker for the built site (`dist/`, after `astro build`).
 *
 * - Every same-site link, image (each `srcset` candidate too), script, stylesheet and icon must
 *   resolve to a file in `dist/`, and a `#fragment` must name an element of the target page.
 * - Other links must be absolute `https:` URLs (or the configured local defaults, `http:` on
 *   localhost). They are not fetched: the check runs offline and must not depend on other sites.
 *
 * - Every page names its language (`<html lang>`): `it` under `/it/`, `en` elsewhere (WP-80). A
 *   link from an Italian page to another page of the site stays in Italian (`/it/…`), except the
 *   language switch (`hreflang`) and a link to the same page in English (a translation's
 *   original).
 * - The legal texts (`/terms/`, `/privacy/`, in each language) show their draft banner until the
 *   build puts them in force (`YGG_TERMS_DATE`, `YGG_PRIVACY_DATE`), and no banner or placeholder
 *   after.
 *
 * Exits with status 1 and lists every broken link.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JSDOM } from "jsdom";
import { privacyInForce, privacyInForceIt, termsInForce, termsInForceIt } from "../src/config.ts";

const dist = new URL("../dist/", import.meta.url).pathname;
const SITE = "http://site.invalid";

function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return htmlFiles(path);
    return name.endsWith(".html") ? [path] : [];
  });
}

/** The file a same-site path is served from, or undefined. */
function target(pathname: string): string | undefined {
  const path = join(dist, decodeURIComponent(pathname));
  if (pathname.endsWith("/")) {
    const index = join(path, "index.html");
    return existsSync(index) ? index : undefined;
  }
  return existsSync(path) && statSync(path).isFile() ? path : undefined;
}

const documents = new Map<string, Document>();
function load(file: string): Document {
  const cached = documents.get(file);
  if (cached) return cached;
  const document = new JSDOM(readFileSync(file, "utf8")).window.document;
  documents.set(file, document);
  return document;
}

/** The page's own URL path, as the server maps it to `file`. */
function pagePath(file: string): string {
  const path = `/${relative(dist, file)}`;
  return path.endsWith("/index.html") ? path.slice(0, -"index.html".length) : path;
}

const ATTRIBUTES: [selector: string, attribute: string][] = [
  ["a[href]", "href"],
  ["link[href]", "href"],
  ["img[src]", "src"],
  ["script[src]", "src"],
  ["source[src]", "src"],
  ["img[srcset]", "srcset"],
  ["source[srcset]", "srcset"],
];

const problems: string[] = [];
let checked = 0;

const files = htmlFiles(dist);
if (files.length === 0) {
  console.error(`No HTML in ${dist}: run astro build first.`);
  process.exit(1);
}

/** The URLs an element's attribute names: one, or each candidate of a `srcset`. */
function urls(element: Element, attribute: string): string[] {
  const raw = element.getAttribute(attribute) ?? "";
  if (attribute !== "srcset") return [raw];
  return raw
    .split(",")
    .map((candidate) => candidate.trim().split(/\s+/)[0] ?? "")
    .filter((url) => url !== "");
}

for (const file of files) {
  const document = load(file);
  const base = new URL(pagePath(file), SITE);
  const italian = pagePath(file).startsWith("/it/");
  const lang = document.documentElement.getAttribute("lang");
  if (lang !== (italian ? "it" : "en")) {
    problems.push(`${pagePath(file)}: <html lang="${lang}">, expected ${italian ? "it" : "en"}`);
  }
  for (const [selector, attribute] of ATTRIBUTES) {
    for (const [element, raw] of [...document.querySelectorAll(selector)].flatMap((element) =>
      urls(element, attribute).map((url) => [element, url] as const),
    )) {
      const rel = element.getAttribute("rel") ?? "";
      // Canonical and sitemap links name the deployed site (YGG_SITE_URL): check their path here.
      const value = ["canonical", "sitemap"].includes(rel) ? new URL(raw, base).pathname : raw;
      // The not-found page names its own route, which only exists as /404.html.
      if (rel === "canonical" && file.endsWith("/404.html")) continue;
      checked += 1;
      const where = `${pagePath(file)}: ${selector.split("[")[0]} ${attribute}="${raw}"`;
      if (value === "" || /^(mailto|tel):/.test(value)) continue;
      let url: URL;
      try {
        url = new URL(value, base);
      } catch {
        problems.push(`${where}: not a URL`);
        continue;
      }
      if (url.origin !== SITE) {
        const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
        if (url.protocol !== "https:" && !local) problems.push(`${where}: not https`);
        continue;
      }
      const found = target(url.pathname);
      if (!found) {
        problems.push(`${where}: ${url.pathname} does not exist`);
        continue;
      }
      if (
        italian &&
        selector === "a[href]" &&
        url.pathname.endsWith("/") &&
        !url.pathname.startsWith("/it/") &&
        !element.hasAttribute("hreflang") &&
        `/it${url.pathname}` !== pagePath(file)
      ) {
        problems.push(`${where}: an Italian page links to the English ${url.pathname}`);
      }
      const id = decodeURIComponent(url.hash.slice(1));
      if (id && found.endsWith(".html") && !load(found).getElementById(id)) {
        problems.push(`${where}: no element #${id} in ${url.pathname}`);
      }
    }
  }
}

// The legal texts carry a draft banner until the operator's review: the terms of use until the
// build sets `YGG_TERMS_DATE`, the privacy notice until it sets `YGG_PRIVACY_DATE` (each with the
// settings it requires). A text in force has no banner and no placeholder.
for (const [path, draft] of [
  ["/terms/", !termsInForce],
  ["/privacy/", !privacyInForce],
  ["/it/terms/", !termsInForceIt],
  ["/it/privacy/", !privacyInForceIt],
] as const) {
  const file = target(path);
  if (!file) {
    problems.push(`${path}: the page does not exist`);
    continue;
  }
  const page = load(file);
  if (draft && !page.querySelector("main [data-legal-draft]")) {
    problems.push(`${path}: no "DRAFT, pending review" banner`);
  }
  if (
    !draft &&
    (page.querySelector("[data-legal-draft]") ||
      /PLACEHOLDER|SEGNAPOSTO/.test(page.body.textContent ?? ""))
  ) {
    problems.push(`${path}: in force, but still a draft banner or a placeholder`);
  }
}

if (problems.length > 0) {
  console.error(`${problems.length} broken link(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`Links: ${checked} checked in ${files.length} pages, none broken.`);
