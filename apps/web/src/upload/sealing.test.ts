// @vitest-environment node
import { createHash } from "node:crypto";
import { randomObjectKey, ready, uuidv7 } from "@yggdrasil/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { encryptChunks, sealAsset } from "../crypto/data.ts";
import { containerReader } from "./sealing.ts";

beforeAll(ready);

describe("containerReader", () => {
  it("produces every range of the container from the plaintext", async () => {
    const key = randomObjectKey();
    const id = uuidv7();
    const plaintext = new Uint8Array(3 * 65536 + 123).map((_, i) => (i * 13) % 251);
    const { seal } = await sealAsset(key, id, 2, plaintext);
    const { header } = seal;
    const whole = await encryptChunks(key, seal, 0, plaintext);
    const container = new Uint8Array([...header.bytes, ...whole]);
    expect(container.length).toBe(header.containerLength);

    const sealed: number[] = [];
    const read = containerReader(header, plaintext, async (first, chunks) => {
      sealed.push(first);
      return encryptChunks(key, seal, first, chunks);
    });
    const size = container.length;
    const ranges = [
      [0, size],
      [0, 37],
      [0, 10],
      [5, 40],
      [37, 37 + 65552],
      [100, 190_000],
      [37 + 65552 - 1, 37 + 2 * 65552 + 1],
      [size - 1, size],
      // Parts of a multipart upload: arbitrary boundaries.
      ...[0, 1, 2].map((n) => [n * 70_000, Math.min(size, (n + 1) * 70_000)]),
    ] as const;
    for (const [start, end] of ranges) {
      const bytes = await read(start, end);
      expect(Buffer.from(bytes).equals(Buffer.from(container.subarray(start, end)))).toBe(true);
    }
    // A header-only range seals nothing.
    sealed.length = 0;
    await read(0, 37);
    expect(sealed).toEqual([]);
  });

  it("matches the size and digest that sealAsset declares", async () => {
    const key = randomObjectKey();
    const id = uuidv7();
    const plaintext = new Uint8Array(65536 * 2).fill(7);
    const declared = await sealAsset(key, id, 1, plaintext);
    const { seal } = declared;
    expect(Buffer.from(seal.header.bytes).equals(Buffer.from(declared.header))).toBe(true);
    const read = containerReader(seal.header, plaintext, async (first, chunks) =>
      encryptChunks(key, seal, first, chunks),
    );
    const container = await read(0, declared.size);
    expect(container.length).toBe(declared.size);
    expect(createHash("sha256").update(container).digest()).toEqual(Buffer.from(declared.sha256));
  });
});
