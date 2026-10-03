import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { fromHex, toHex } from "../scripts/vector-util.ts";
import { suite } from "../src/hpke.ts";

// RFC 9180 test vector for the YGG1 suite, base mode (specs/ygg1/vectors/rfc9180.json).

interface Rfc9180 {
  mode: number;
  kem_id: number;
  kdf_id: number;
  aead_id: number;
  info: string;
  ikmR: string;
  ikmE: string;
  skRm: string;
  pkRm: string;
  skEm: string;
  pkEm: string;
  enc: string;
  encryptions: { aad: string; ct: string; pt: string }[];
  exports: { exporter_context: string; L: number; exported_value: string }[];
}

const { vector: v } = JSON.parse(
  readFileSync(new URL("../../../specs/ygg1/vectors/rfc9180.json", import.meta.url), "utf8"),
) as { vector: Rfc9180 };

const hex = async (buffer: Promise<ArrayBuffer>) => toHex(new Uint8Array(await buffer));

test("suite identifiers", () => {
  expect([v.mode, v.kem_id, v.kdf_id, v.aead_id]).toEqual([0, 0x20, 0x01, 0x03]);
  expect([suite.kem.id, suite.kdf.id, suite.aead.id]).toEqual([0x20, 0x01, 0x03]);
});

test("DeriveKeyPair", async () => {
  for (const [ikm, sk, pk] of [
    [v.ikmR, v.skRm, v.pkRm],
    [v.ikmE, v.skEm, v.pkEm],
  ] as const) {
    const pair = await suite.kem.deriveKeyPair(fromHex(ikm));
    expect(await hex(suite.kem.serializePrivateKey(pair.privateKey))).toBe(sk);
    expect(await hex(suite.kem.serializePublicKey(pair.publicKey))).toBe(pk);
  }
});

test("single-shot seal and open (sequence 0)", async () => {
  const [first] = v.encryptions;
  if (!first) throw new Error("no encryption");
  const recipientPublicKey = await suite.kem.deserializePublicKey(fromHex(v.pkRm));
  const sealed = await suite.seal(
    { recipientPublicKey, info: fromHex(v.info), ekm: fromHex(v.ikmE) },
    fromHex(first.pt),
    fromHex(first.aad),
  );
  expect(toHex(new Uint8Array(sealed.enc))).toBe(v.enc);
  expect(toHex(new Uint8Array(sealed.ct))).toBe(first.ct);

  const recipientKey = await suite.kem.deserializePrivateKey(fromHex(v.skRm));
  const opened = suite.open(
    { recipientKey, enc: fromHex(v.enc), info: fromHex(v.info) },
    fromHex(first.ct),
    fromHex(first.aad),
  );
  expect(await hex(opened)).toBe(first.pt);
});

test("sequence numbers and exports", async () => {
  const recipientPublicKey = await suite.kem.deserializePublicKey(fromHex(v.pkRm));
  const sender = await suite.createSenderContext({
    recipientPublicKey,
    info: fromHex(v.info),
    ekm: fromHex(v.ikmE),
  });
  const recipient = await suite.createRecipientContext({
    recipientKey: await suite.kem.deserializePrivateKey(fromHex(v.skRm)),
    enc: fromHex(v.enc),
    info: fromHex(v.info),
  });
  for (const e of v.encryptions) {
    expect(await hex(sender.seal(fromHex(e.pt), fromHex(e.aad)))).toBe(e.ct);
    expect(await hex(recipient.open(fromHex(e.ct), fromHex(e.aad)))).toBe(e.pt);
  }
  for (const x of v.exports) {
    expect(await hex(recipient.export(fromHex(x.exporter_context), x.L))).toBe(x.exported_value);
  }
});
