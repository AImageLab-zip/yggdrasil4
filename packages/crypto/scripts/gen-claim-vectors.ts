// Writes the deterministic test vectors of YGG1 1.12 to specs/ygg1/vectors (specs/ygg1 §6.6,
// §9.5): processor claims, which a processor signs to collect the tokens of its registrations.
// Run through `make gen`; CI fails if the committed vectors drift.

import { lib, ready } from "../src/sodium.ts";
import {
  encodeProcessorClaim,
  type ProcessorClaim,
  signProcessorClaim,
  verifyProcessorClaim,
} from "../src/statement.ts";
import { seeded, toHex, write } from "./vector-util.ts";

await ready();

const seed = seeded("v1.12 processor ed25519", 32);
const ed25519 = lib().crypto_sign_seed_keypair(seed).publicKey;
const x25519 = seeded("v1.12 processor x25519", 32);
const otherSeed = seeded("v1.12 other ed25519", 32);
const otherEd25519 = lib().crypto_sign_seed_keypair(otherSeed).publicKey;

const fields = (over: Partial<ProcessorClaim> = {}): ProcessorClaim => ({
  origin: "https://ygg.example.org",
  x25519,
  ed25519,
  time: 1_793_750_400_000,
  ...over,
});

function json(claim: ProcessorClaim) {
  return { ...claim, x25519: toHex(claim.x25519), ed25519: toHex(claim.ed25519) };
}

const positive = (
  [
    ["claim", fields()],
    ["with-port", fields({ origin: "http://127.0.0.1:8000" })],
    ["ipv6", fields({ origin: "http://[::1]:5173" })],
  ] as const
).map(([name, claim]) => {
  const signed = signProcessorClaim(seed, claim);
  return {
    name,
    seed: toHex(seed),
    fields: json(claim),
    claim: toHex(signed.statement),
    signature: toHex(signed.signature),
  };
});
const base = positive[0];
if (!base) throw new Error("no base vector");

function flip(hex: string, at: number): string {
  const bytes = Buffer.from(hex, "hex");
  bytes[at] = (bytes[at] ?? 0) ^ 1;
  return bytes.toString("hex");
}

const claimBytes = Buffer.from(base.claim, "hex");
const negative = [
  // Signed by another key than the one the claim names.
  {
    name: "other-signer",
    claim: base.claim,
    signature: toHex(signProcessorClaim(otherSeed, fields()).signature),
    error: "authentication-failed",
  },
  {
    name: "claims-other-key",
    claim: toHex(encodeProcessorClaim(fields({ ed25519: otherEd25519 }))),
    signature: base.signature,
    error: "authentication-failed",
  },
  {
    name: "flipped-signature",
    claim: base.claim,
    signature: flip(base.signature, 0),
    error: "authentication-failed",
  },
  // The claim changed after signing: the time, the X25519 key.
  {
    name: "changed-time",
    claim: flip(base.claim, claimBytes.length - 1),
    signature: base.signature,
    error: "authentication-failed",
  },
  {
    name: "changed-x25519",
    claim: flip(base.claim, claimBytes.length - 72),
    signature: base.signature,
    error: "authentication-failed",
  },
  // Off the canonical encoding.
  {
    name: "other-domain",
    claim: flip(base.claim, 5),
    signature: base.signature,
    error: "malformed",
  },
  {
    name: "other-version",
    claim: flip(base.claim, 10),
    signature: base.signature,
    error: "malformed",
  },
  {
    name: "trailing-byte",
    claim: `${base.claim}00`,
    signature: base.signature,
    error: "malformed",
  },
  { name: "short", claim: base.claim.slice(0, -2), signature: base.signature, error: "malformed" },
  {
    name: "uppercase-origin",
    claim: toHex(
      Buffer.concat([
        claimBytes.subarray(0, 12),
        Buffer.from("HTTPS://YGG.EXAMPLE.ORG"),
        claimBytes.subarray(12 + 23),
      ]),
    ),
    signature: base.signature,
    error: "malformed",
  },
].map((n) => ({ ...n, base: base.name }));

for (const n of negative) {
  const code = (() => {
    try {
      verifyProcessorClaim({
        statement: Buffer.from(n.claim, "hex"),
        signature: Buffer.from(n.signature, "hex"),
      });
      return "no error";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  })();
  if (code !== n.error) throw new Error(`${n.name}: ${code}`);
}

const invalid = [
  { name: "path", fields: { origin: "https://ygg.example.org/" } },
  { name: "no-scheme", fields: { origin: "ygg.example.org" } },
  { name: "other-scheme", fields: { origin: "ftp://ygg.example.org" } },
  { name: "uppercase", fields: { origin: "https://Ygg.example.org" } },
  { name: "too-long", fields: { origin: `https://${"a".repeat(248)}` } },
  { name: "negative-time", fields: { time: -1 } },
  { name: "fractional-time", fields: { time: 1.5 } },
];
for (const n of invalid) {
  const code = (() => {
    try {
      encodeProcessorClaim(fields(n.fields));
      return "no error";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  })();
  if (code !== "invalid-argument") throw new Error(`${n.name}: ${code}`);
}

write("processor-claims.json", {
  description:
    "YGG1 1.12 processor claims (specs/ygg1 §6.6, §9.5). A positive vector's `fields` (keys in hex, `time` in milliseconds) encode to `claim`; the processor's Ed25519 `seed` signs it to `signature`, which verifies under the claim's own `ed25519` key. A negative vector verifies `claim` with `signature` and expects `error`. `invalid` lists fields merged over the first positive vector's that an encoder MUST refuse (`invalid-argument`).",
  positive,
  negative,
  invalid,
});
