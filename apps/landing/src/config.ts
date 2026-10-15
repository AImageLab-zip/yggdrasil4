/**
 * Build-time settings of the landing site and docs. Everything is static: these values are read
 * once, when `astro build` runs, and end up as plain links in the HTML.
 *
 * - `YGG_SITE_URL`: where this site is served (canonical URLs, the sitemap, security.txt).
 * - `YGG_APP_URL`: the web app; "Request a project" opens its `/request` route.
 * - `YGG_SOURCE_URL`: the source of the running version (AGPL §13), as for the web app. A fork
 *   points it at its own repository.
 * - `YGG_STATUS_URL`: the status page, if the operator has one. Unset, the footer omits the link.
 * - `YGG_SECURITY_CONTACT`: where vulnerabilities are reported (security.txt `Contact`). Defaults
 *   to the repository's private vulnerability reporting.
 * - `YGG_OPERATOR`, `YGG_OPERATOR_ADDRESS`, `YGG_OPERATOR_EMAIL`, `YGG_OPERATOR_COURTS`: the
 *   institution that runs this installation for its own projects (spec §16), named in the terms
 *   of use and the privacy notice. Unset, those pages show placeholders: the software ships no
 *   operator's details.
 * - `YGG_INSTITUTION_NAME`: the institution that runs this installation, as the web app names it
 *   (spec §16, WP-79). The landing page's hero names it; unset, it names no institution.
 * - `YGG_TERMS_DATE`: the date (YYYY-MM-DD) the terms of use take effect. Unset, they are a draft
 *   with a "DRAFT, pending review" banner; set, every operator setting is required.
 */

function url(name: string, fallback: string): string {
  const value = process.env[name] || fallback;
  // Throws on a malformed value, so a bad setting fails the build rather than the links.
  return new URL(value).href.replace(/\/$/, "");
}

const optional = (name: string): string | undefined =>
  process.env[name] ? url(name, "") : undefined;

export const siteUrl = url("YGG_SITE_URL", "http://localhost:4321");
export const appUrl = url("YGG_APP_URL", "http://localhost:5173");
export const sourceUrl = url("YGG_SOURCE_URL", "https://github.com/lorenzobrg/yggdrasil4");
export const statusUrl = optional("YGG_STATUS_URL");
export const securityContact = url("YGG_SECURITY_CONTACT", `${sourceUrl}/security/advisories/new`);

/** The public request form of the web app (spec §16; architecture §15, deviation 6). */
export const requestUrl = `${appUrl}/request`;

/** A file or directory of the repository, on the source host, at the default branch. */
export const sourceFile = (path: string): string =>
  `${sourceUrl}/${path.endsWith("/") ? "tree" : "blob"}/main/${path.replace(/\/$/, "")}`;

const text = (name: string): string | undefined => process.env[name]?.trim() || undefined;

/** The institution that runs this installation, unset in a build that names none. */
export const institutionName = text("YGG_INSTITUTION_NAME");

/** The operator's name, unset in a build that names no operator. */
export const operatorName = text("YGG_OPERATOR");

/** The operator's details, or the placeholders an operator fills in (spec §16). */
export const operator = {
  name: text("YGG_OPERATOR") ?? "[PLACEHOLDER: the operator, the institution running this service]",
  address: text("YGG_OPERATOR_ADDRESS") ?? "[PLACEHOLDER: the operator's address]",
  email: text("YGG_OPERATOR_EMAIL"),
  courts: text("YGG_OPERATOR_COURTS") ?? "[PLACEHOLDER: the courts with jurisdiction]",
};

/** `operator` for the Italian pages: the same settings, the placeholders in Italian. */
export const operatorIt = {
  name:
    text("YGG_OPERATOR") ?? "[SEGNAPOSTO: il gestore, l'istituzione che gestisce questo servizio]",
  address: text("YGG_OPERATOR_ADDRESS") ?? "[SEGNAPOSTO: l'indirizzo del gestore]",
  email: text("YGG_OPERATOR_EMAIL"),
  courts: text("YGG_OPERATOR_COURTS") ?? "[SEGNAPOSTO: il foro competente]",
};

function termsDate(locale: string): string | undefined {
  const value = text("YGG_TERMS_DATE");
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`YGG_TERMS_DATE: "${value}" is not a YYYY-MM-DD date`);
  }
  const missing = [
    "YGG_OPERATOR",
    "YGG_OPERATOR_ADDRESS",
    "YGG_OPERATOR_EMAIL",
    "YGG_OPERATOR_COURTS",
  ].filter((name) => !text(name));
  if (missing.length > 0) throw new Error(`YGG_TERMS_DATE needs ${missing.join(", ")}`);
  return new Date(value).toLocaleDateString(locale, { dateStyle: "long", timeZone: "UTC" });
}

/** The day the terms of use took effect ("10 October 2026"), or undefined while they are a draft. */
export const termsInForce = termsDate("en-GB");

/** `termsInForce` for the Italian pages ("10 ottobre 2026"). */
export const termsInForceIt = termsDate("it-IT");
