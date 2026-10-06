import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addIntegrity, cspHash, sri } from "./sri.ts";

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Yggdrasil</title>
    <script type="module" crossorigin src="/assets/index-a.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/chunk-b.js">
    <link rel="stylesheet" crossorigin href="/assets/index-c.css">
    <link rel="icon" href="/favicon.svg">
  </head>
  <body><div id="root"></div></body>
</html>`;

const FILES: Record<string, string> = {
  "/assets/index-a.js": "console.log('a')",
  "/assets/chunk-b.js": "export const b = 1",
  "/assets/index-c.css": "body{}",
};
const read = (path: string) => new TextEncoder().encode(FILES[path] ?? "");

describe("addIntegrity", () => {
  it("hashes scripts, stylesheets and preloads, and puts the import map first", () => {
    const integrity = { "/assets/index-a.js": sri(FILES["/assets/index-a.js"] ?? "") };
    const { html, scriptHash } = addIntegrity(PAGE, integrity, read);
    const expected = (path: string) =>
      `sha384-${createHash("sha384")
        .update(FILES[path] ?? "")
        .digest("base64")}`;
    expect(html).toContain(
      `<script type="module" crossorigin src="/assets/index-a.js" integrity="${expected("/assets/index-a.js")}"></script>`,
    );
    expect(html).toContain(
      `<link rel="modulepreload" crossorigin href="/assets/chunk-b.js" integrity="${expected("/assets/chunk-b.js")}">`,
    );
    expect(html).toContain(
      `href="/assets/index-c.css" integrity="${expected("/assets/index-c.css")}"`,
    );
    // Icons and other links are left alone.
    expect(html).toContain('<link rel="icon" href="/favicon.svg">');

    const map = JSON.stringify({ integrity });
    expect(html.indexOf('<script type="importmap">')).toBeLessThan(html.indexOf("index-a.js"));
    expect(html).toContain(`<script type="importmap">${map}</script>`);
    expect(scriptHash).toBe(cspHash(map));
    expect(scriptHash).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/);
  });

  it("refuses a page it has already processed", () => {
    const { html } = addIntegrity(PAGE, {}, read);
    expect(() => addIntegrity(html, {}, read)).toThrow(/import map/);
  });
});
