/**
 * The production security headers on the Vite dev server (WP-38, review finding I1), so a change
 * that breaks the Content Security Policy fails in `make dev-web` and `make e2e`, not only in
 * `make smoke`. The policy is the one Caddy sends (deploy/caddy/Caddyfile), with only what Vite's
 * client needs on top:
 *
 * - `script-src` allows the page's inline scripts by hash, computed for each HTML response: in
 *   development these are the React Refresh preamble Vite injects (in production, the import
 *   map). No `'unsafe-inline'`, no `'unsafe-eval'`.
 * - `connect-src` adds the dev server's own `ws:` origin, for hot module replacement.
 *
 * Everything else matches production: no `data:` or `blob:` anywhere, `frame-ancestors 'none'`
 * and the same framing, referrer and isolation headers.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { cspHash } from "./sri.ts";

/** Inline `<script>` elements (no `src`) of an HTML page, as CSP hash sources. */
export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, body]) => body ?? "")
    .filter((body) => body.trim() !== "")
    .map(cspHash);
}

export function devPolicy(storageOrigin: string, host: string | undefined, hashes: string[]) {
  return [
    "default-src 'none'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...hashes].join(" "),
    "worker-src 'self'",
    ["connect-src 'self'", host ? `ws://${host}` : "", storageOrigin].filter(Boolean).join(" "),
    "img-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(self), payment=(), usb=(), xr-spatial-tracking=()",
};

const isHtml = (res: ServerResponse) =>
  String(res.getHeader("content-type") ?? "").includes("text/html");

/** Sends the production headers on every response of the dev server. */
export function devSecurityHeaders(storageOrigin: string): Plugin {
  // Every inline script the dev server has served, listed in every policy: the browser takes the
  // CSP of a 304 for its cached page, and a 304 carries no page to hash. Page requests also lose
  // their validators, so a page is always served whole and hashed.
  const seen = new Set<string>();
  return {
    name: "ygg-dev-security-headers",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const host = req.headers.host;
        if (req.headers.accept?.includes("text/html")) delete req.headers["if-none-match"];
        const policy = () => devPolicy(storageOrigin, host, [...seen]);
        for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
        // Scripts and workers take the policy from their own responses, as in production.
        res.setHeader("Content-Security-Policy", policy());
        const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
        res.end = ((chunk?: unknown, ...rest: unknown[]) => {
          if (!res.headersSent && isHtml(res) && chunk !== undefined && chunk !== null) {
            const html = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array);
            for (const hash of inlineScriptHashes(html.toString())) seen.add(hash);
            res.setHeader("Content-Security-Policy", policy());
          }
          return end(chunk, ...rest);
        }) as ServerResponse["end"];
        next();
      });
    },
  };
}
