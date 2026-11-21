import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { entryFiles, measure } from "./budget.ts";

describe("budget", () => {
  it("counts the entry, its preloads and its stylesheet, each once", () => {
    const html = `<script type="module" crossorigin src="/assets/index-a.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/chunk-b.js">
      <link rel="modulepreload" crossorigin href="/assets/chunk-b.js">
      <link rel="stylesheet" crossorigin href="/assets/index-c.css">
      <link rel="icon" href="/favicon.svg">`;
    expect(entryFiles(html)).toEqual([
      "assets/index-a.js",
      "assets/chunk-b.js",
      "assets/index-c.css",
    ]);
  });

  it("adds up gzipped sizes", () => {
    const bytes = new TextEncoder().encode("a".repeat(1000));
    const { total } = measure(["x", "y"], () => bytes);
    expect(total).toBe(2 * gzipSync(bytes, { level: 9 }).length);
  });
});
