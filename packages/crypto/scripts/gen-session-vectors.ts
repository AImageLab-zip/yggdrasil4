// Writes the deterministic test vectors of YGG1 1.5 to specs/ygg1/vectors (specs/ygg1 §4.4,
// §9.2): the session key of a job and messages of an interactive session both ways.
// Run through `make gen`; CI fails if the committed vectors drift.

import { sha256 } from "@noble/hashes/sha2.js";
import { boundAad, encodeBoundContext, sealBoundObjectWithNonce } from "../src/bound.ts";
import { deriveObjectKey } from "../src/keys.ts";
import { sessionKey } from "../src/session.ts";
import { ready } from "../src/sodium.ts";
import { seeded, toHex, write } from "./vector-util.ts";

await ready();

const projectId = "0190f8a5-3000-7000-8000-000000000001";
const jobId = "0190f8a6-6000-7000-8000-000000000001";
const parametersId = "0190f8a6-6000-7000-8000-000000000002";
const other = "0190f8a6-ffff-7000-8000-000000000001";
// The epoch secret is given by its seed label (`seeded` in vector-util.ts: the SHA-256 of
// "YGG1 test vector <label> 0"), and the keys by their SHA-256, so the file holds no key bytes.
const EPOCH_SECRET_LABEL = "v1.5 epoch secret";
const epochSecret = seeded(EPOCH_SECRET_LABEL, 32);
const parametersKey = deriveObjectKey(epochSecret, parametersId);
const key = await sessionKey(parametersKey, jobId);

const messages: [string, "member" | "processor", number, string][] = [
  ["member-0", "member", 0, '{"type":"prompt","id":1}'],
  ["member-1", "member", 1, '{"type":"prompt","id":2}'],
  ["processor-0", "processor", 0, '{"type":"ready"}'],
  ["processor-1", "processor", 1, '{"type":"mask","id":1}'],
  ["member-large-seq", "member", 0xffff_ffff, '{"type":"end"}'],
];
const positive = messages.map(([name, sender, seq, text]) => {
  const ref = {
    context: { type: "session-message", projectId, jobId, sender, seq } as const,
    objectId: jobId,
    revision: 0,
  };
  const nonce = seeded(`session nonce ${name}`, 24);
  const plaintext = new TextEncoder().encode(text);
  return {
    name,
    sender,
    seq,
    contextBytes: toHex(encodeBoundContext(ref.context)),
    aad: toHex(boundAad(ref)),
    nonce: toHex(nonce),
    plaintext: toHex(plaintext),
    sealed: toHex(sealBoundObjectWithNonce(key, plaintext, ref, nonce)),
  };
});

write("session-messages.json", {
  description:
    'YGG1 1.5 interactive session messages (specs/ygg1 §4.4, §9.2). The epoch secret is SHA-256("YGG1 test vector " ‖ `epochSecretLabel` ‖ " 0"); the parameters\' key is the job\'s `bound-job-parameters` key derived from it and `parametersId` (SHA-256 `parametersKeySha256`); the session key is HKDF-SHA256(ikm = parameters key, salt = empty, info = "YGG1 session-key" ‖ jobId) (SHA-256 `sessionKeySha256`). Each positive vector is a `session-message` small object (version 2) under the session key with object ID `jobId`, revision 0 and the context `projectId ‖ jobId ‖ u8(len(sender)) ‖ sender ‖ u32be(seq)`. A negative vector opens `sealed` of `base` with overrides of `sender`, `seq`, `jobId` or `key` ("parameters": the parameters\' key itself) and expects `error`; `invalid[]` lists contexts an encoder refuses.',
  projectId,
  jobId,
  parametersId,
  epochSecretLabel: EPOCH_SECRET_LABEL,
  parametersKeySha256: toHex(sha256(parametersKey)),
  sessionKeySha256: toHex(sha256(key)),
  positive,
  negative: [
    {
      name: "reflected-to-its-sender",
      base: "member-0",
      sender: "processor",
      error: "authentication-failed",
    },
    { name: "out-of-order", base: "member-1", seq: 0, error: "authentication-failed" },
    { name: "repeated", base: "processor-0", seq: 1, error: "authentication-failed" },
    { name: "other-job", base: "processor-1", jobId: other, error: "authentication-failed" },
    { name: "parameters-key", base: "member-0", key: "parameters", error: "authentication-failed" },
  ],
  invalid: [
    { name: "unknown-sender", sender: "server", seq: 0 },
    { name: "seq-negative", sender: "member", seq: -1 },
    { name: "seq-too-large", sender: "member", seq: 0x1_0000_0000 },
  ],
});
