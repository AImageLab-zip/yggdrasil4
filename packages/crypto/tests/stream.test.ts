import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import {
  BOUND_TYPES,
  CHUNK_SIZE,
  chunkSpan,
  chunksForRange,
  containerDigest,
  decryptAsset,
  decryptChunk,
  deriveObjectKey,
  encryptAsset,
  encryptChunk,
  isUuidv7,
  newAssetHeader,
  openKey,
  openSmallObject,
  parseAssetHeader,
  publicKeyOf,
  randomObjectKey,
  ready,
  sealKey,
  sealSmallObject,
  uuidv7,
  Ygg1Error,
} from "../src/index.ts";

beforeAll(ready);

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of chunks) parts.push(part);
  return Buffer.concat(parts);
}

async function code(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Ygg1Error) return error.code;
    throw error;
  }
  return "no error";
}

function footprint(): number {
  (globalThis as { gc?: () => void }).gc?.();
  const m = process.memoryUsage();
  return m.heapUsed + m.external;
}

test("encrypts 200 MiB from a generator with bounded memory, then reads a middle chunk", async () => {
  const BLOCK = 1 << 20;
  const LENGTH = 200 * BLOCK + 12_345;
  // Block j is filled with j mod 251; the generator reuses one buffer.
  function* source(): Generator<Uint8Array> {
    const block = new Uint8Array(BLOCK);
    for (let j = 0, sent = 0; sent < LENGTH; j++) {
      const size = Math.min(BLOCK, LENGTH - sent);
      block.fill(j % 251);
      yield block.subarray(0, size);
      sent += size;
    }
  }

  const key = randomObjectKey();
  const assetId = uuidv7();
  const middle = 1601; // inside block 100
  const baseline = footprint();
  let peak = 0;
  let header: Uint8Array | undefined;
  let middleChunk: Uint8Array | undefined;
  let size = 0;
  let index = -1;
  for await (const part of encryptAsset(
    { key, assetId, epoch: 1, keyMode: "sealed", plaintextLength: LENGTH },
    source(),
  )) {
    if (index === -1) header = part;
    if (index === middle) middleChunk = part;
    size += part.length;
    index++;
    if (index % 256 === 0) peak = Math.max(peak, footprint() - baseline);
  }

  const parsed = await parseAssetHeader(header ?? new Uint8Array());
  expect(index).toBe(parsed.chunkCount);
  expect(size).toBe(parsed.containerLength);
  expect(peak).toBeLessThan(48 * 1024 * 1024);
  const plaintext = decryptChunk(key, assetId, parsed, middle, middleChunk ?? new Uint8Array());
  expect(plaintext).toEqual(new Uint8Array(CHUNK_SIZE).fill(Math.floor(middle / 16) % 251));
  expect(chunksForRange(parsed, middle * CHUNK_SIZE + 5, middle * CHUNK_SIZE + 6)).toEqual({
    first: middle,
    last: middle,
  });
});

describe("asset API", () => {
  test("round trip with a random nonce prefix", async () => {
    const key = randomObjectKey();
    const assetId = uuidv7();
    const plaintext = new Uint8Array(randomBytes(70_000));
    const params = {
      key,
      assetId,
      epoch: 3,
      keyMode: "sealed" as const,
      plaintextLength: plaintext.length,
    };
    const a = await collect(encryptAsset(params, [plaintext]));
    const b = await collect(encryptAsset(params, [plaintext]));
    expect(a).not.toEqual(b);
    expect(await decryptAsset(key, assetId, a)).toEqual(plaintext);
  });

  test("accepts async sources", async () => {
    const key = randomObjectKey();
    const assetId = uuidv7();
    async function* source() {
      yield new Uint8Array(3).fill(1);
      yield new Uint8Array(0);
      yield new Uint8Array(2).fill(2);
    }
    const container = await collect(
      encryptAsset({ key, assetId, epoch: 1, keyMode: "derived", plaintextLength: 5 }, source()),
    );
    expect(await decryptAsset(key, assetId, container)).toEqual(Uint8Array.of(1, 1, 1, 2, 2));
  });

  test("rejects a source that does not match the declared length", async () => {
    const params = {
      key: randomObjectKey(),
      assetId: uuidv7(),
      epoch: 1,
      keyMode: "derived" as const,
    };
    expect(
      await code(() =>
        collect(encryptAsset({ ...params, plaintextLength: 4 }, [new Uint8Array(5)])),
      ),
    ).toBe("invalid-argument");
    expect(
      await code(() =>
        collect(encryptAsset({ ...params, plaintextLength: 6 }, [new Uint8Array(5)])),
      ),
    ).toBe("invalid-argument");
  });

  test("rejects bad arguments", async () => {
    const ok = {
      key: randomObjectKey(),
      assetId: uuidv7(),
      epoch: 1,
      keyMode: "derived" as const,
      plaintextLength: 0,
    };
    for (const bad of [
      { key: new Uint8Array(31) },
      { assetId: "0190f8a4-7c1e-4b2a-8f3d-1c2b3a4d5e6f" },
      { assetId: "0190F8A4-7C1E-7B2A-8F3D-1C2B3A4D5E6F" },
      { epoch: 0 },
      { epoch: 2 ** 32 },
      { plaintextLength: -1 },
      { plaintextLength: 2 ** 53 },
    ]) {
      expect(await code(() => collect(encryptAsset({ ...ok, ...bad }, [])))).toBe(
        "invalid-argument",
      );
    }
  });

  test("range reads check the index and the chunk length", async () => {
    const key = randomObjectKey();
    const assetId = uuidv7();
    const container = await collect(
      encryptAsset(
        { key, assetId, epoch: 1, keyMode: "derived", plaintextLength: CHUNK_SIZE + 1 },
        [new Uint8Array(CHUNK_SIZE + 1)],
      ),
    );
    const header = await parseAssetHeader(container);
    const { start, end } = chunkSpan(header, 1);
    expect(end).toBe(container.length);
    expect(await code(() => decryptChunk(key, assetId, header, 2, new Uint8Array(17)))).toBe(
      "malformed",
    );
    expect(
      await code(() => decryptChunk(key, assetId, header, 1, container.subarray(start, end - 1))),
    ).toBe("malformed");
    expect(
      await code(() =>
        decryptChunk(key, assetId, header, 0, container.subarray(37, 37 + CHUNK_SIZE + 16)),
      ),
    ).toBe("no error");
  });
});

describe("chunk by chunk", () => {
  test("chunks sealed one at a time make the container that decrypts", async () => {
    for (const length of [0, 1, CHUNK_SIZE, 2 * CHUNK_SIZE + 7]) {
      const key = randomObjectKey();
      const assetId = uuidv7();
      const plaintext = new Uint8Array(randomBytes(length));
      const header = await newAssetHeader("derived", 3, length);
      expect(header.epoch).toBe(3);
      const parts = [header.bytes];
      for (let index = 0; index < header.chunkCount; index++) {
        const start = index * CHUNK_SIZE;
        const end = Math.min(length, start + CHUNK_SIZE);
        const sealed = encryptChunk(key, assetId, header, index, plaintext.subarray(start, end));
        // Sealing again under the same header gives the same bytes: ranges can be redone.
        expect(encryptChunk(key, assetId, header, index, plaintext.subarray(start, end))).toEqual(
          sealed,
        );
        const span = chunkSpan(header, index);
        expect(sealed.length).toBe(span.end - span.start);
        parts.push(sealed);
      }
      const container = Buffer.concat(parts);
      expect(container.length).toBe(header.containerLength);
      expect(await decryptAsset(key, assetId, container)).toEqual(plaintext);
      expect(containerDigest(key, assetId, header, plaintext)).toEqual(
        new Uint8Array(createHash("sha256").update(container).digest()),
      );
    }
  });

  test("new headers get fresh nonce prefixes", async () => {
    const a = await newAssetHeader("derived", 1, 10);
    const b = await newAssetHeader("derived", 1, 10);
    expect(a.noncePrefix).not.toEqual(b.noncePrefix);
  });

  test("wrong lengths and indices are refused", async () => {
    const key = randomObjectKey();
    const assetId = uuidv7();
    const header = await newAssetHeader("sealed", 1, CHUNK_SIZE + 1);
    expect(await code(() => encryptChunk(key, assetId, header, 0, new Uint8Array(1)))).toBe(
      "invalid-argument",
    );
    expect(await code(() => encryptChunk(key, assetId, header, 2, new Uint8Array(1)))).toBe(
      "invalid-argument",
    );
    expect(await code(() => containerDigest(key, assetId, header, new Uint8Array(3)))).toBe(
      "invalid-argument",
    );
    expect(await code(() => newAssetHeader("derived", 0, 1))).toBe("invalid-argument");
  });
});

describe("small objects and sealed keys", () => {
  test("small-object round trip uses a fresh nonce", () => {
    const key = deriveObjectKey(randomObjectKey(), uuidv7());
    const context = { type: "annotation-draft", objectId: uuidv7() };
    const plaintext = new TextEncoder().encode("{}");
    const a = sealSmallObject(key, plaintext, context);
    expect(a).not.toEqual(sealSmallObject(key, plaintext, context));
    expect(openSmallObject(key, a, { ...context, revision: 0 })).toEqual(plaintext);
  });

  test("small-object types are restricted", async () => {
    const key = randomObjectKey();
    for (const type of ["", "Entity", "a".repeat(33), "entity meta"]) {
      expect(
        await code(() => sealSmallObject(key, new Uint8Array(), { type, objectId: uuidv7() })),
      ).toBe("invalid-argument");
    }
  });

  test("version 1 refuses the context-bound types of YGG1 1.1", async () => {
    const key = randomObjectKey();
    const v1 = sealSmallObject(key, new Uint8Array(), {
      type: "job-parameters",
      objectId: uuidv7(),
    });
    for (const type of BOUND_TYPES) {
      const objectId = uuidv7();
      expect(await code(() => sealSmallObject(key, new Uint8Array(), { type, objectId }))).toBe(
        "invalid-argument",
      );
      expect(await code(() => openSmallObject(key, v1, { type, objectId }))).toBe(
        "invalid-argument",
      );
    }
  });

  test("sealKey round trip", async () => {
    const privateKey = randomObjectKey();
    const key = randomObjectKey();
    const context = { purpose: "object-key", subjectId: uuidv7(), epoch: 4 };
    const sealed = await sealKey(publicKeyOf(privateKey), key, context);
    expect(sealed.length).toBe(80);
    expect(await openKey(privateKey, sealed, context)).toEqual(key);
    expect(await code(() => sealKey(publicKeyOf(privateKey), new Uint8Array(16), context))).toBe(
      "invalid-argument",
    );
  });
});

test("uuidv7", () => {
  const ids = new Set(Array.from({ length: 1000 }, () => uuidv7()));
  expect(ids.size).toBe(1000);
  for (const id of ids) expect(isUuidv7(id)).toBe(true);
  expect(uuidv7(0x0190_f8a4_7c1e).startsWith("0190f8a4-7c1e-7")).toBe(true);
});
