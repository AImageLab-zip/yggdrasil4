// Live TypeScript ⇄ Python cross-check, driven by sdk/python-processor/tests/test_crypto_interop.py.
// Reads objects Python encrypted on stdin, prints their plaintexts plus fresh objects encrypted here
// for Python to decrypt.

import { readFileSync } from "node:fs";
import {
  BOUND_PURPOSES,
  type BoundContext,
  decryptAsset,
  EXPORT_PURPOSES,
  encryptAsset,
  generateIdentity,
  type KeyMode,
  type LogState,
  type OutputType,
  openBoundObject,
  openKey,
  openSmallObject,
  publicKeyOf,
  randomObjectKey,
  ready,
  sealBoundObject,
  sealKey,
  sealSmallObject,
  signOutput,
  uuidv7,
  verifyOutput,
} from "../src/index.ts";
import { fromHex, toHex } from "./vector-util.ts";

interface Input {
  assets: { key: string; assetId: string; container: string }[];
  small: { key: string; type: string; objectId: string; revision: number; sealed: string }[];
  sealedKeys: {
    recipientPrivateKey: string;
    purpose: string;
    subjectId: string;
    epoch: number;
    root?: string | null;
    exportId?: string | null;
    sealed: string;
  }[];
  bound: {
    key: string;
    context: BoundContext;
    objectId: string;
    revision: number;
    sealed: string;
  }[];
  outputs: {
    processorId: string;
    publicKey: string;
    root: string;
    type: OutputType;
    objectId: string;
    revision: number;
    epoch: number;
    sealedKey: string;
    content: string;
    signature: string;
  }[];
}

interface OutputJson {
  processorId: string;
  type: OutputType;
  objectId: string;
  revision: number;
  epoch: number;
  sealedKey: string;
  content: string;
}
const outputOf = (o: OutputJson) => ({
  processorId: o.processorId,
  type: o.type,
  objectId: o.objectId,
  revision: o.revision,
  epoch: o.epoch,
  sealedKey: fromHex(o.sealedKey),
  content: fromHex(o.content),
});
/** The part of a replayed log `verifyOutput` reads: its root and one processor's key. */
function stateFor(root: Uint8Array, processorId: string, ed25519: Uint8Array): LogState {
  const processor = {
    entryId: "interop",
    descriptorSha256: new Uint8Array(32),
    x25519: new Uint8Array(32),
    ed25519,
    access: "per-job" as const,
    active: true,
  };
  return {
    projectId: uuidv7(),
    root,
    head: { seq: 1, hash: root },
    members: new Map(),
    invitations: new Map(),
    processors: new Map([[processorId, processor]]),
    epochs: new Map(),
    epoch: 0,
    manifest: null,
  };
}

await ready();
const input = JSON.parse(readFileSync(0, "utf8")) as Input;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const opened = {
  assets: await Promise.all(
    input.assets.map(async (a) =>
      toHex(await decryptAsset(fromHex(a.key), a.assetId, fromHex(a.container))),
    ),
  ),
  small: input.small.map((s) => toHex(openSmallObject(fromHex(s.key), fromHex(s.sealed), s))),
  sealedKeys: await Promise.all(
    input.sealedKeys.map(async (k) =>
      toHex(
        await openKey(fromHex(k.recipientPrivateKey), fromHex(k.sealed), {
          purpose: k.purpose,
          subjectId: k.subjectId,
          epoch: k.epoch,
          ...(k.root ? { root: fromHex(k.root) } : {}),
          ...(k.exportId ? { exportId: k.exportId } : {}),
        }),
      ),
    ),
  ),
  bound: input.bound.map((b) => toHex(openBoundObject(fromHex(b.key), fromHex(b.sealed), b))),
  outputs: input.outputs.map((o) => {
    const state = stateFor(fromHex(o.root), o.processorId, fromHex(o.publicKey));
    verifyOutput(state, outputOf(o), fromHex(o.signature));
    return "verified";
  }),
};

const assets = [];
for (const [i, size] of [0, 1, 65536, 2 * 65536 + 7].entries()) {
  const plaintext = new Uint8Array(size).map(() => random(1)[0] ?? 0);
  const params = {
    key: randomObjectKey(),
    assetId: uuidv7(),
    epoch: i + 1,
    keyMode: (i % 2 ? "sealed" : "derived") as KeyMode,
    plaintextLength: size,
  };
  const parts: Uint8Array[] = [];
  for await (const part of encryptAsset(params, [plaintext])) parts.push(part);
  assets.push({
    key: toHex(params.key),
    assetId: params.assetId,
    plaintext: toHex(plaintext),
    container: toHex(Buffer.concat(parts)),
  });
}

const small = [0, 5].map((revision) => {
  const key = randomObjectKey();
  const context = { type: "annotation-draft", objectId: uuidv7(), revision };
  const plaintext = random(50 + revision);
  return {
    key: toHex(key),
    ...context,
    plaintext: toHex(plaintext),
    sealed: toHex(sealSmallObject(key, plaintext, context)),
  };
});

const root = random(32);
const sealedKeys = await Promise.all(
  [
    "object-key",
    "object-key-grant",
    "bound-object-key-grant",
    "bound-epoch-key",
    "export-key-grant",
  ].map(async (purpose, i) => {
    const recipientPrivateKey = randomObjectKey();
    const key = randomObjectKey();
    const isBound = BOUND_PURPOSES.includes(purpose);
    const exportId = EXPORT_PURPOSES.includes(purpose) ? uuidv7() : null;
    const context = { purpose, subjectId: uuidv7(), epoch: 3 + i };
    const sealed = await sealKey(publicKeyOf(recipientPrivateKey), key, {
      ...context,
      ...(isBound ? { root } : {}),
      ...(exportId ? { exportId } : {}),
    });
    return {
      recipientPrivateKey: toHex(recipientPrivateKey),
      ...context,
      root: isBound ? toHex(root) : null,
      exportId,
      key: toHex(key),
      sealed: toHex(sealed),
    };
  }),
);

const projectId = uuidv7();
const contexts: BoundContext[] = [
  { type: "entity-meta", projectId, kind: "series", parentId: uuidv7() },
  {
    type: "annotation-payload",
    projectId,
    targetKind: "asset",
    targetId: uuidv7(),
    task: "lesions@7",
  },
  { type: "job-log", projectId, jobId: uuidv7() },
  { type: "audit-reason", projectId },
  { type: "bound-job-parameters", projectId, jobId: uuidv7() },
  { type: "bound-export-parameters", projectId, exportId: uuidv7(), destination: "host" },
];
const bound = contexts.map((context, revision) => {
  const key = randomObjectKey();
  const ref = { context, objectId: uuidv7(), revision };
  const plaintext = random(40 + revision);
  return {
    key: toHex(key),
    ...ref,
    plaintext: toHex(plaintext),
    sealed: toHex(sealBoundObject(key, plaintext, ref)),
  };
});

const processor = generateIdentity().ed25519;
const processorId = uuidv7();
const outputs = (["asset", "annotation-payload", "job-log"] as const).map((type, i) => {
  const output = {
    processorId,
    type,
    objectId: uuidv7(),
    revision: i,
    epoch: 2 + i,
    sealedKey: random(80),
    content: random(37 + i),
  };
  return {
    processorId,
    publicKey: toHex(processor.publicKey),
    root: toHex(root),
    type,
    objectId: output.objectId,
    revision: output.revision,
    epoch: output.epoch,
    sealedKey: toHex(output.sealedKey),
    content: toHex(output.content),
    signature: toHex(signOutput(processor.privateKey, { ...output, root })),
  };
});

process.stdout.write(
  JSON.stringify({ opened, fresh: { assets, small, sealedKeys, bound, outputs } }),
);
