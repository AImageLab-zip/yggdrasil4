// Writes the deterministic YGG1 test vectors to specs/ygg1/vectors (specs/ygg1 §9).
// Run through `make gen`; CI fails if the committed vectors drift.

import { createHash } from "node:crypto";
import {
  type AssetHeader,
  buildHeader,
  CHUNK_SIZE,
  chunkSpan,
  encryptAssetWithPrefix,
  HEADER_BYTES,
  parseAssetHeader,
  sealChunk,
} from "../src/asset.ts";
import { u32be, u64be } from "../src/bytes.ts";
import { hpkeInfo, publicKeyOf, type SealContext, sealKeyWithEphemeral } from "../src/hpke.ts";
import { deriveObjectKey, type KeyMode } from "../src/keys.ts";
import { type SmallObjectContext, sealSmallObjectWithNonce } from "../src/small.ts";
import { ready } from "../src/sodium.ts";
import { uuidToBytes } from "../src/uuid.ts";
import {
  applyMutations,
  type Mutation,
  patternBytes,
  seeded,
  toHex,
  write,
} from "./vector-util.ts";

await ready();

const EPOCH = 7;
const epochSecret = seeded("epoch secret 7", 32);
const otherEpochSecret = seeded("epoch secret 8", 32);
const ids = {
  a: "0190f8a4-7c1e-7b2a-8f3d-1c2b3a4d5e6f",
  b: "0190f8a4-7c1e-7d10-9a01-23456789abcd",
  c: "0191a2b3-c4d5-7e6f-b012-3456789abcde",
  other: "0192ffff-0000-7000-8000-000000000001",
};

// Object keys (§2.1).

write("object-keys.json", {
  description:
    "YGG1 object-key derivation: key = BLAKE2b-256(key = epochSecret, 'YGG1 object-key' ‖ objectId).",
  vectors: [
    [epochSecret, ids.a],
    [epochSecret, ids.b],
    [otherEpochSecret, ids.a],
  ].map(([secret, id]) => ({
    epochSecret: toHex(secret as Uint8Array),
    objectId: id,
    key: toHex(deriveObjectKey(secret as Uint8Array, id as string)),
  })),
});

// Assets (§3).

interface AssetVector {
  name: string;
  epochSecret?: string;
  epoch: number;
  keyMode: KeyMode;
  assetId: string;
  key: string;
  noncePrefix: string;
  plaintextLength: number;
  plaintextSha256: string;
  container: string;
}

const assets = new Map<
  string,
  { vector: AssetVector; container: Uint8Array; header: AssetHeader }
>();

async function asset(
  name: string,
  length: number,
  assetId: string,
  keyMode: KeyMode,
  key: Uint8Array,
): Promise<void> {
  const noncePrefix = seeded(`nonce prefix ${name}`, 15);
  const plaintext = patternBytes(0, length);
  const parts: Uint8Array[] = [];
  const params = { key, assetId, epoch: EPOCH, keyMode, plaintextLength: length };
  for await (const part of encryptAssetWithPrefix(params, [plaintext], noncePrefix))
    parts.push(part);
  const container = new Uint8Array(Buffer.concat(parts));
  assets.set(name, {
    container,
    header: await parseAssetHeader(container),
    vector: {
      name,
      ...(keyMode === "derived" ? { epochSecret: toHex(epochSecret) } : {}),
      epoch: EPOCH,
      keyMode,
      assetId,
      key: toHex(key),
      noncePrefix: toHex(noncePrefix),
      plaintextLength: length,
      plaintextSha256: createHash("sha256").update(plaintext).digest("hex"),
      container: toHex(container),
    },
  });
}

const sizes = [0, 1, 65535, 65536, 65537, 3 * 65536 + 5];
for (const [i, size] of sizes.entries()) {
  const id = `0190f8a4-7c1e-7${(0x100 + i).toString(16)}-8000-${size.toString(16).padStart(12, "0")}`;
  await asset(`asset-${size}`, size, id, "derived", deriveObjectKey(epochSecret, id));
}
await asset("asset-sealed-100", 100, ids.c, "sealed", seeded("sealed asset key", 32));

function base(name: string): { container: Uint8Array; header: AssetHeader; vector: AssetVector } {
  const found = assets.get(name);
  if (!found) throw new Error(name);
  return found;
}

function splice(offset: number, deleteCount: number, insert: Uint8Array): Mutation {
  return { op: "splice", offset, deleteCount, insert: toHex(insert) };
}

/** Replaces one header byte range. */
function headerField(offset: number, value: Uint8Array): Mutation {
  return splice(offset, value.length, value);
}

function flipBit(bytes: Uint8Array, offset: number): Mutation {
  return splice(offset, 1, Uint8Array.of((bytes[offset] ?? 0) ^ 0x01));
}

const a65537 = base("asset-65537");
const a65537Id = uuidToBytes(a65537.vector.assetId);
const a65537Key = Buffer.from(a65537.vector.key, "hex");
const chunk1 = chunkSpan(a65537.header, 1);
// The final 1-byte chunk sealed as if it were not last, and a forged extra chunk after it.
const notLast = sealChunk(
  a65537Key,
  a65537Id,
  a65537.header,
  1,
  false,
  patternBytes(CHUNK_SIZE, 1),
);
const extra = sealChunk(
  a65537Key,
  a65537Id,
  a65537.header,
  2,
  true,
  patternBytes(CHUNK_SIZE + 1, 1),
);
const otherKey = deriveObjectKey(otherEpochSecret, a65537.vector.assetId);
const sealedHeaderAsDerived = buildHeader(
  "derived",
  EPOCH,
  100,
  base("asset-sealed-100").header.noncePrefix,
);

type AssetNegative = {
  name: string;
  base: string;
  mutations: Mutation[];
  assetId?: string;
  key?: string;
  error: string;
};

const assetNegatives: AssetNegative[] = [
  {
    name: "truncated-final-chunk",
    base: "asset-65537",
    mutations: [{ op: "truncate", length: chunk1.start }],
    error: "malformed",
  },
  {
    name: "truncated-inside-chunk",
    base: "asset-65537",
    mutations: [{ op: "truncate", length: chunk1.end - 1 }],
    error: "malformed",
  },
  {
    name: "truncated-to-header",
    base: "asset-0",
    mutations: [{ op: "truncate", length: HEADER_BYTES }],
    error: "malformed",
  },
  {
    name: "truncated-header",
    base: "asset-0",
    mutations: [{ op: "truncate", length: HEADER_BYTES - 1 }],
    error: "malformed",
  },
  {
    name: "truncated-with-adjusted-length",
    base: "asset-65537",
    mutations: [headerField(14, u64be(CHUNK_SIZE)), { op: "truncate", length: chunk1.start }],
    error: "authentication-failed",
  },
  {
    name: "swapped-chunks",
    base: "asset-196613",
    mutations: [{ op: "swapChunks", a: 0, b: 1 }],
    error: "authentication-failed",
  },
  {
    name: "last-flag-cleared",
    base: "asset-65537",
    mutations: [splice(chunk1.start, chunk1.end - chunk1.start, notLast)],
    error: "authentication-failed",
  },
  {
    name: "appended-chunk",
    base: "asset-65537",
    mutations: [
      splice(chunk1.start, chunk1.end - chunk1.start, notLast),
      splice(chunk1.end, 0, extra),
    ],
    error: "malformed",
  },
  {
    name: "appended-byte",
    base: "asset-1",
    mutations: [splice(HEADER_BYTES + 17, 0, Uint8Array.of(0))],
    error: "malformed",
  },
  {
    name: "header-plaintext-length",
    base: "asset-65537",
    mutations: [headerField(14, u64be(65538))],
    error: "malformed",
  },
  {
    name: "header-chunk-size",
    base: "asset-65537",
    mutations: [headerField(10, u32be(32768))],
    error: "malformed",
  },
  {
    name: "header-magic",
    base: "asset-1",
    mutations: [headerField(0, Uint8Array.of(0x59, 0x47, 0x47, 0x32))],
    error: "malformed",
  },
  {
    name: "header-version",
    base: "asset-1",
    mutations: [headerField(4, Uint8Array.of(2))],
    error: "malformed",
  },
  {
    name: "header-unknown-key-mode",
    base: "asset-1",
    mutations: [headerField(5, Uint8Array.of(3))],
    error: "malformed",
  },
  {
    name: "header-epoch-zero",
    base: "asset-1",
    mutations: [headerField(6, u32be(0))],
    error: "malformed",
  },
  {
    name: "header-epoch",
    base: "asset-65537",
    mutations: [headerField(6, u32be(EPOCH + 1))],
    error: "authentication-failed",
  },
  {
    name: "header-key-mode",
    base: "asset-sealed-100",
    mutations: [headerField(0, sealedHeaderAsDerived)],
    error: "authentication-failed",
  },
  {
    name: "header-nonce-prefix",
    base: "asset-65537",
    mutations: [flipBit(a65537.container, 30)],
    error: "authentication-failed",
  },
  {
    name: "wrong-asset-id",
    base: "asset-65537",
    mutations: [],
    assetId: ids.other,
    error: "authentication-failed",
  },
  {
    name: "wrong-epoch-key",
    base: "asset-65537",
    mutations: [],
    key: toHex(otherKey),
    error: "authentication-failed",
  },
  {
    name: "flipped-ciphertext-bit",
    base: "asset-65537",
    mutations: [flipBit(a65537.container, HEADER_BYTES + 100)],
    error: "authentication-failed",
  },
  {
    name: "flipped-tag-bit",
    base: "asset-65537",
    mutations: [flipBit(a65537.container, chunk1.end - 1)],
    error: "authentication-failed",
  },
];
// Every negative must actually differ from its base in what it feeds the decryptor.
for (const n of assetNegatives) {
  const mutated = applyMutations(base(n.base).container, n.mutations);
  if (!n.assetId && !n.key && Buffer.compare(mutated, base(n.base).container) === 0)
    throw new Error(n.name);
}

write("assets.json", {
  description:
    "YGG1 asset containers (specs/ygg1 §3, §9). Plaintext byte k is k mod 251. Negative vectors mutate the container of `base`.",
  positive: [...assets.values()].map((a) => a.vector),
  negative: assetNegatives,
});

// Small objects (§4).

interface SmallVector {
  name: string;
  key: string;
  type: string;
  objectId: string;
  revision: number;
  nonce: string;
  plaintext: string;
  sealed: string;
}

const small: SmallVector[] = [];
function smallObject(
  name: string,
  key: Uint8Array,
  context: Required<SmallObjectContext>,
  text: string,
): void {
  const nonce = seeded(`small nonce ${name}`, 24);
  const plaintext = new TextEncoder().encode(text);
  small.push({
    name,
    key: toHex(key),
    ...context,
    nonce: toHex(nonce),
    plaintext: toHex(plaintext),
    sealed: toHex(sealSmallObjectWithNonce(key, plaintext, context, nonce)),
  });
}
// Version 1 types only: the context-bound types of YGG1 1.1 (entity-meta, annotation-payload, …)
// are version 2 (small-objects-v2.json), and version 1 functions refuse them.
smallObject(
  "job-parameters",
  seeded("granted parameters key", 32),
  { type: "job-parameters", objectId: ids.a, revision: 0 },
  '{"threshold":0.5,"organs":["liver"]}',
);
smallObject(
  "annotation-draft",
  deriveObjectKey(epochSecret, ids.b),
  { type: "annotation-draft", objectId: ids.b, revision: 3 },
  '{"body":{"value":"glioma"},"selector":{"kind":"whole"}}',
);
smallObject(
  "trust-store-empty",
  seeded("trust store key", 32),
  { type: "trust-store", objectId: ids.c, revision: 0 },
  "",
);
smallObject(
  "draft-store",
  seeded("draft store key", 32),
  { type: "draft-store", objectId: ids.c, revision: 0 },
  "Rimozione su richiesta del paziente — §17",
);

const s0 = Buffer.from(small[0]?.sealed ?? "", "hex");
write("small-objects.json", {
  description:
    "YGG1 small objects of version 1 (specs/ygg1 §4, §9). Since YGG1 1.1 the positive vectors use only version 1 types; a version 1 reader refuses a context-bound type with invalid-argument. Negative vectors mutate `sealed` of `base` and may override its context or key.",
  positive: small,
  negative: [
    {
      name: "wrong-object-id",
      base: "job-parameters",
      mutations: [],
      objectId: ids.other,
      error: "authentication-failed",
    },
    {
      name: "wrong-type",
      base: "job-parameters",
      mutations: [],
      type: "draft-store",
      error: "authentication-failed",
    },
    {
      name: "wrong-revision",
      base: "annotation-draft",
      mutations: [],
      revision: 2,
      error: "authentication-failed",
    },
    {
      name: "wrong-epoch-key",
      base: "annotation-draft",
      mutations: [],
      key: toHex(deriveObjectKey(otherEpochSecret, ids.b)),
      error: "authentication-failed",
    },
    {
      name: "flipped-nonce-bit",
      base: "job-parameters",
      mutations: [flipBit(s0, 5)],
      error: "authentication-failed",
    },
    {
      name: "flipped-tag-bit",
      base: "job-parameters",
      mutations: [flipBit(s0, s0.length - 1)],
      error: "authentication-failed",
    },
    {
      name: "truncated",
      base: "job-parameters",
      mutations: [{ op: "truncate", length: s0.length - 1 }],
      error: "authentication-failed",
    },
    {
      name: "shorter-than-minimum",
      base: "trust-store-empty",
      mutations: [{ op: "truncate", length: 40 }],
      error: "malformed",
    },
    {
      name: "context-bound-entity-meta",
      base: "job-parameters",
      mutations: [],
      type: "entity-meta",
      error: "invalid-argument",
    },
    {
      name: "context-bound-annotation-payload",
      base: "annotation-draft",
      mutations: [],
      type: "annotation-payload",
      error: "invalid-argument",
    },
    {
      name: "unknown-version",
      base: "job-parameters",
      mutations: [splice(0, 1, Uint8Array.of(2))],
      error: "malformed",
    },
  ],
});

// HPKE key sealing (§6).

const epochPrivate = seeded("epoch 7 private key", 32);
const processorPrivate = seeded("processor private key", 32);
const strangerPrivate = seeded("stranger private key", 32);
const hpke: Record<string, unknown>[] = [];
async function sealed(
  name: string,
  recipientPrivate: Uint8Array,
  context: SealContext,
  key: Uint8Array,
): Promise<void> {
  const recipientPublic = publicKeyOf(recipientPrivate);
  const ephemeralIkm = seeded(`ephemeral ${name}`, 32);
  hpke.push({
    name,
    recipientPrivateKey: toHex(recipientPrivate),
    recipientPublicKey: toHex(recipientPublic),
    ephemeralIkm: toHex(ephemeralIkm),
    ...context,
    info: toHex(await hpkeInfo(recipientPublic, context)),
    key: toHex(key),
    sealed: toHex(await sealKeyWithEphemeral(recipientPublic, key, context, ephemeralIkm)),
  });
}
await sealed(
  "object-key",
  epochPrivate,
  { purpose: "object-key", subjectId: ids.c, epoch: EPOCH },
  seeded("sealed asset key", 32),
);
await sealed(
  "object-key-grant",
  processorPrivate,
  { purpose: "object-key-grant", subjectId: ids.a, epoch: EPOCH },
  deriveObjectKey(epochSecret, ids.a),
);

const h0 = Buffer.from(String(hpke[0]?.sealed), "hex");
write("hpke.json", {
  description:
    "YGG1 HPKE key sealing (specs/ygg1 §6, §9). `ephemeralIkm` fixes the ephemeral key through RFC 9180 DeriveKeyPair. Negative vectors open `sealed` of `base` with overrides.",
  positive: hpke,
  negative: [
    {
      name: "wrong-purpose",
      base: "object-key",
      mutations: [],
      purpose: "object-key-grant",
      error: "authentication-failed",
    },
    {
      name: "wrong-subject",
      base: "object-key",
      mutations: [],
      subjectId: ids.other,
      error: "authentication-failed",
    },
    {
      name: "wrong-epoch",
      base: "object-key",
      mutations: [],
      epoch: EPOCH + 1,
      error: "authentication-failed",
    },
    {
      name: "wrong-recipient",
      base: "object-key",
      mutations: [],
      recipientPrivateKey: toHex(strangerPrivate),
      error: "authentication-failed",
    },
    {
      name: "flipped-enc-bit",
      base: "object-key",
      mutations: [flipBit(h0, 3)],
      error: "authentication-failed",
    },
    {
      name: "flipped-ciphertext-bit",
      base: "object-key",
      mutations: [flipBit(h0, 40)],
      error: "authentication-failed",
    },
    {
      name: "truncated",
      base: "object-key",
      mutations: [{ op: "truncate", length: h0.length - 1 }],
      error: "malformed",
    },
  ],
});
