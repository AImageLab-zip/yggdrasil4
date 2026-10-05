/**
 * Build-time settings of the landing site and docs. Everything is static: these values are read
 * once, when `astro build` runs, and end up as plain links in the HTML.
 *
 * - `YGG_SITE_URL`: where this site is served (canonical URLs, the sitemap, security.txt).
 * - `YGG_APP_URL`: the web app; "Request a hosted project" opens its `/request` route.
 * - `YGG_SOURCE_URL`: the source of the running version (AGPL §13), as for the web app. A fork
 *   points it at its own repository.
 * - `YGG_STATUS_URL`: the status page, if the operator has one. Unset, the footer omits the link.
 * - `YGG_SECURITY_CONTACT`: where vulnerabilities are reported (security.txt `Contact`). Defaults
 *   to the repository's private vulnerability reporting.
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
