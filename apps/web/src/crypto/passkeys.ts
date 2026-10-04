/**
 * Passkey ceremonies that unlock keys. WebAuthn runs on the page, so a PRF output exists here
 * once: it goes straight to the crypto worker (its buffer transferred, so the page keeps no
 * copy) and is removed from anything sent to the server.
 */
import {
  base64URLStringToBuffer,
  type PublicKeyCredentialCreationOptionsJSON,
  startRegistration,
} from "@simplewebauthn/browser";
import { PRF_INPUT } from "@yggdrasil/crypto";
import { transfer } from "@yggdrasil/plugin-api/rpc";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { keyWorker } from "./keys.ts";

/** The PRF evaluation every unlocking ceremony asks for. */
export const prfExtension = { prf: { eval: { first: PRF_INPUT } } };

interface PrfResults {
  prf?: { enabled?: boolean; results?: { first?: BufferSource } };
}

/**
 * Splits a ceremony's client extension results into what may go to the server (`prf.enabled`
 * only) and the PRF output, if the authenticator gave one.
 */
export function takePrfOutput<T extends object>(
  results: T,
): { results: T; output: Uint8Array<ArrayBuffer> | undefined } {
  const { prf, ...rest } = results as T & PrfResults;
  const first = prf?.results?.first;
  const output =
    first === undefined
      ? undefined
      : first instanceof ArrayBuffer
        ? new Uint8Array(first)
        : new Uint8Array(first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength));
  const safe = prf?.enabled === undefined ? rest : { ...rest, prf: { enabled: prf.enabled } };
  return { results: safe as T, output };
}

/** Zeroes a PRF output the page still holds (one handed over is detached already). */
export function wipe(output: Uint8Array | undefined): void {
  if (output && output.byteLength > 0) output.fill(0);
}

/** Moves a PRF output into the worker; `output` is detached afterwards. */
export async function handOverPrfOutput(
  credentialId: Uint8Array,
  output: Uint8Array<ArrayBuffer>,
): Promise<void> {
  await keyWorker().stashPasskeyOutput(credentialId, transfer(output, [output.buffer]));
}

/**
 * A local ceremony (no server round trip) with one of `credentialIds`, or any passkey of this
 * site when empty, that hands the PRF output to the worker. False when the passkey gave none.
 */
export async function evaluatePasskey(credentialIds: readonly Uint8Array[]): Promise<boolean> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: credentialIds.map((id) => ({ type: "public-key", id: id.slice() })),
      userVerification: "required",
      extensions: prfExtension,
    },
  })) as PublicKeyCredential | null;
  if (!credential) return false;
  const { output } = takePrfOutput(credential.getClientExtensionResults());
  if (!output) return false;
  await handOverPrfOutput(new Uint8Array(credential.rawId), output);
  return true;
}

export type PasskeyCredential = Schemas["PasskeyCredential"];

/**
 * Registers a new passkey for this account. With `unlock`, its PRF output goes to the worker:
 * from `create()` when the authenticator evaluates PRF there, else from a following `get()`.
 */
export async function registerPasskey(
  name: string,
  { unlock = false } = {},
): Promise<{ passkey: PasskeyCredential; canUnlock: boolean }> {
  const { challengeId, options } = unwrap(await api.POST("/v1/me/passkeys/options"));
  const optionsJSON = options as unknown as PublicKeyCredentialCreationOptionsJSON;
  const credential = await startRegistration({
    optionsJSON: {
      ...optionsJSON,
      extensions: { ...optionsJSON.extensions, ...(unlock ? prfExtension : { prf: {} }) },
    },
  });
  const { results, output } = takePrfOutput(credential.clientExtensionResults);
  try {
    const passkey = unwrap(
      await api.POST("/v1/me/passkeys", {
        body: {
          challengeId,
          credential: { ...credential, clientExtensionResults: results },
          name: name.trim() || null,
        },
      }),
    );
    if (!unlock || !passkey.prf) return { passkey, canUnlock: false };
    const credentialId = new Uint8Array(base64URLStringToBuffer(credential.rawId));
    if (output) {
      await handOverPrfOutput(credentialId, output);
      return { passkey, canUnlock: true };
    }
    return { passkey, canUnlock: await evaluatePasskey([credentialId]) };
  } finally {
    wipe(output);
  }
}
