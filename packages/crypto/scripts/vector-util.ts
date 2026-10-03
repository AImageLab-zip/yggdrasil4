// Helpers shared by the vector generator and the Vitest suite (specs/ygg1 §9).

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { CHUNK_SIZE, HEADER_BYTES, TAG_BYTES } from "../src/asset.ts";

const OUT = new URL("../../../specs/ygg1/vectors/", import.meta.url);

/** Deterministic test bytes: SHA-256 blocks of a label. */
export function seeded(label: string, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let block = 0; block * 32 < length; block++) {
    const digest = createHash("sha256").update(`YGG1 test vector ${label} ${block}`).digest();
    out.set(digest.subarray(0, Math.min(32, length - block * 32)), block * 32);
  }
  return out;
}

export function write(name: string, data: unknown): void {
  writeFileSync(new URL(name, OUT), `${JSON.stringify(data, null, 2)}\n`);
}

export type Mutation =
  | { op: "truncate"; length: number }
  | { op: "swapChunks"; a: number; b: number }
  | { op: "splice"; offset: number; deleteCount: number; insert: string };

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) throw new Error("bad hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** The vector plaintext pattern: byte k is k mod 251. */
export function patternBytes(start: number, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (start + i) % 251;
  return out;
}

function chunkStart(index: number): number {
  return HEADER_BYTES + index * (CHUNK_SIZE + TAG_BYTES);
}

export function applyMutations(container: Uint8Array, mutations: readonly Mutation[]): Uint8Array {
  let bytes: Uint8Array = new Uint8Array(container);
  for (const m of mutations) {
    if (m.op === "truncate") {
      bytes = bytes.slice(0, m.length);
    } else if (m.op === "swapChunks") {
      const size = CHUNK_SIZE + TAG_BYTES;
      const a = bytes.slice(chunkStart(m.a), chunkStart(m.a) + size);
      const b = bytes.slice(chunkStart(m.b), chunkStart(m.b) + size);
      if (a.length !== size || b.length !== size) throw new Error("swapChunks needs full chunks");
      bytes.set(b, chunkStart(m.a));
      bytes.set(a, chunkStart(m.b));
    } else {
      const insert = fromHex(m.insert);
      const out = new Uint8Array(bytes.length - m.deleteCount + insert.length);
      out.set(bytes.subarray(0, m.offset));
      out.set(insert, m.offset);
      out.set(bytes.subarray(m.offset + m.deleteCount), m.offset + insert.length);
      bytes = out;
    }
  }
  return bytes;
}
