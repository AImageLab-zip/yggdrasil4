/**
 * The sign-up proof of work (spec §9, `ygg_api.auth.signup`): find the number `n` ≤ `maxNumber`
 * for which hex(SHA-256(salt ‖ n)) is the server's `challenge`. ALTCHA's scheme, solved here with
 * no third-party service; on average half of `maxNumber` hashes, in slices that leave the page
 * responsive.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export interface ProofChallenge {
  readonly algorithm: "SHA-256";
  readonly challenge: string;
  readonly salt: string;
  readonly maxNumber: number;
  readonly signature: string;
}

export interface Proof {
  readonly salt: string;
  readonly number: number;
  readonly signature: string;
}

/** Hashes between two yields to the event loop. */
const SLICE = 2000;

export async function solveProof(
  challenge: ProofChallenge,
  signal?: AbortSignal,
): Promise<Proof | null> {
  for (let start = 0; start <= challenge.maxNumber; start += SLICE) {
    signal?.throwIfAborted();
    const end = Math.min(start + SLICE - 1, challenge.maxNumber);
    for (let number = start; number <= end; number++) {
      if (bytesToHex(sha256(utf8ToBytes(`${challenge.salt}${number}`))) === challenge.challenge) {
        return { salt: challenge.salt, number, signature: challenge.signature };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return null;
}
