import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { solveProof } from "./proofOfWork.ts";

const challengeOf = (salt: string, number: number) =>
  bytesToHex(sha256(utf8ToBytes(`${salt}${number}`)));

describe("solveProof", () => {
  it("finds the number the server hashed", async () => {
    const salt = `${"ab".repeat(12)}.1900000000`;
    const proof = await solveProof({
      algorithm: "SHA-256",
      challenge: challengeOf(salt, 4321),
      salt,
      maxNumber: 5000,
      signature: "f".repeat(64),
    });
    expect(proof).toEqual({ salt, number: 4321, signature: "f".repeat(64) });
  });

  it("gives up past maxNumber", async () => {
    const salt = `${"cd".repeat(12)}.1900000000`;
    const proof = await solveProof({
      algorithm: "SHA-256",
      challenge: challengeOf(salt, 99),
      salt,
      maxNumber: 50,
      signature: "0".repeat(64),
    });
    expect(proof).toBeNull();
  });
});
