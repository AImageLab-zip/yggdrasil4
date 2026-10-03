// Live TypeScript ⇄ Python cross-check, driven by sdk/python-processor/tests/test_crypto_interop.py.
// Reads objects Python encrypted on stdin, prints their plaintexts plus fresh objects encrypted here
// for Python to decrypt.

import { readFileSync } from "node:fs";
import {
  decryptAsset,
  encryptAsset,
  type KeyMode,
  openKey,
  openSmallObject,
  publicKeyOf,
  randomObjectKey,
  ready,
  sealKey,
  sealSmallObject,
  uuidv7,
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
    sealed: string;
  }[];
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
      toHex(await openKey(fromHex(k.recipientPrivateKey), fromHex(k.sealed), k)),
    ),
  ),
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
  const context = { type: "annotation-payload", objectId: uuidv7(), revision };
  const plaintext = random(50 + revision);
  return {
    key: toHex(key),
    ...context,
    plaintext: toHex(plaintext),
    sealed: toHex(sealSmallObject(key, plaintext, context)),
  };
});

const sealedKeys = await Promise.all(
  ["object-key", "object-key-grant"].map(async (purpose, i) => {
    const recipientPrivateKey = randomObjectKey();
    const key = randomObjectKey();
    const context = { purpose, subjectId: uuidv7(), epoch: 3 + i };
    const sealed = await sealKey(publicKeyOf(recipientPrivateKey), key, context);
    return {
      recipientPrivateKey: toHex(recipientPrivateKey),
      ...context,
      key: toHex(key),
      sealed: toHex(sealed),
    };
  }),
);

process.stdout.write(JSON.stringify({ opened, fresh: { assets, small, sealedKeys } }));
