import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSums, parseSums } from "./sums.ts";

const FILES: Record<string, string> = {
  "index.html": "<!doctype html>",
  "assets/index-a.js": "import('./chunk-b.js')",
  "assets/chunk-b.js": "export const b = 1",
  "assets/decode.worker-c.js": 'fetch(new URL("/assets/codec-d.wasm", import.meta.url))',
  "assets/codec-d.wasm": "\0asm",
  "assets/font-e.woff2": "font",
};
const hex = (text: string) => createHash("sha256").update(text).digest("hex");
const sums = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([path, text]) => `${hex(text)}  ./${path}`)
    .join("\n");

let dist: string;
beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "ygg-sums-"));
  mkdirSync(join(dist, "assets"));
  for (const [path, text] of Object.entries(FILES)) writeFileSync(join(dist, path), text);
});
afterEach(() => rmSync(dist, { recursive: true, force: true }));

describe("checkSums", () => {
  it("passes when every script and WebAssembly file is listed with its hash", () => {
    expect(checkSums(dist, sums(FILES))).toEqual([]);
  });

  it("fails on a script or codec that is missing or altered", () => {
    const { "assets/codec-d.wasm": _codec, ...rest } = FILES;
    expect(checkSums(dist, sums(rest))).toEqual([
      "assets/codec-d.wasm is not listed in SHA256SUMS",
    ]);
    const { "assets/decode.worker-c.js": _worker, ...noWorker } = FILES;
    expect(checkSums(dist, sums(noWorker))).toEqual([
      "assets/decode.worker-c.js is not listed in SHA256SUMS",
    ]);
    writeFileSync(join(dist, "assets/chunk-b.js"), "export const b = 2");
    expect(checkSums(dist, sums(FILES))).toEqual([
      "assets/chunk-b.js does not match its SHA256SUMS entry",
    ]);
  });

  it("fails when a script names a codec the build does not contain", () => {
    rmSync(join(dist, "assets/codec-d.wasm"));
    const { "assets/codec-d.wasm": _codec, ...rest } = FILES;
    expect(checkSums(dist, sums(rest))).toEqual([
      "assets/decode.worker-c.js names /assets/codec-d.wasm, which is not in the build",
    ]);
  });

  it("reads sha256sum output and refuses anything else", () => {
    expect(parseSums(`${"a".repeat(64)}  ./assets/x.js\n${"b".repeat(64)} *y.wasm\n`)).toEqual(
      new Map([
        ["assets/x.js", "a".repeat(64)],
        ["y.wasm", "b".repeat(64)],
      ]),
    );
    expect(() => parseSums("not a sum line")).toThrow(/unreadable line/);
  });
});
