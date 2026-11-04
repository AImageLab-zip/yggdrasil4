import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import { fromHex, toHex } from "../scripts/vector-util.ts";
import {
  decodeProcessorClaim,
  encodeProcessorClaim,
  type ProcessorClaim,
  ready,
  signProcessorClaim,
  verifyProcessorClaim,
  Ygg1Error,
} from "../src/index.ts";

// The processor claims of YGG1 1.12 (specs/ygg1 §6.6, vectors processor-claims.json), checked by
// both reference implementations.

interface Fields {
  origin: string;
  x25519: string;
  ed25519: string;
  time: number;
}
interface Vectors {
  positive: { name: string; seed: string; fields: Fields; claim: string; signature: string }[];
  negative: { name: string; claim: string; signature: string; error: string }[];
  invalid: { name: string; fields: Partial<Fields> }[];
}

const V = JSON.parse(
  readFileSync(
    new URL("../../../specs/ygg1/vectors/processor-claims.json", import.meta.url),
    "utf8",
  ),
) as Vectors;

function claimOf(fields: Fields): ProcessorClaim {
  return { ...fields, x25519: fromHex(fields.x25519), ed25519: fromHex(fields.ed25519) };
}

function code(run: () => unknown): string {
  try {
    run();
    return "no error";
  } catch (e) {
    return e instanceof Ygg1Error ? e.code : String(e);
  }
}

beforeAll(ready);

describe("processor claims", () => {
  test.each(V.positive.map((v) => [v.name, v] as const))("%s", (_, v) => {
    const claim = claimOf(v.fields);
    expect(toHex(encodeProcessorClaim(claim))).toBe(v.claim);
    const signed = signProcessorClaim(fromHex(v.seed), claim);
    expect(toHex(signed.signature)).toBe(v.signature);
    const decoded = verifyProcessorClaim({
      statement: fromHex(v.claim),
      signature: fromHex(v.signature),
    });
    expect(decoded).toEqual(claimOf(v.fields));
    expect(decodeProcessorClaim(fromHex(v.claim)).time).toBe(v.fields.time);
  });

  test.each(V.negative.map((v) => [v.name, v] as const))("refuses %s", (_, v) => {
    const signed = { statement: fromHex(v.claim), signature: fromHex(v.signature) };
    expect(code(() => verifyProcessorClaim(signed))).toBe(v.error);
  });

  test.each(V.invalid.map((v) => [v.name, v] as const))("an encoder refuses %s", (_, v) => {
    const base = V.positive[0];
    if (!base) throw new Error("no base vector");
    const fields = { ...base.fields, ...v.fields };
    expect(code(() => encodeProcessorClaim(claimOf(fields)))).toBe("invalid-argument");
  });
});
