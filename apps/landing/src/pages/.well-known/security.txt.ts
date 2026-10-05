import type { APIRoute } from "astro";
import { securityContact, siteUrl } from "../../config.ts";

/**
 * RFC 9116. `Expires` is 180 days after the build (or after `SOURCE_DATE_EPOCH`, so a
 * reproducible build gives the same file): a site nobody rebuilds stops vouching for its contact.
 */
const DAY = 86_400_000;

export const GET: APIRoute = () => {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const built = epoch ? Number(epoch) * 1000 : Date.now();
  const expires = new Date(built + 180 * DAY);
  expires.setUTCHours(0, 0, 0, 0);
  const body = [
    `Contact: ${securityContact}`,
    `Expires: ${expires.toISOString().replace(".000Z", "Z")}`,
    "Preferred-Languages: en",
    `Canonical: ${siteUrl}/.well-known/security.txt`,
    `Policy: ${siteUrl}/security/`,
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
