import { ascii, concat, equalBytes, hkdf, isUint, requireLength, u32be } from "./bytes.ts";
import { invalidArgument, malformed, rejected } from "./errors.ts";
import { openKey, publicKeyOf, sealKeyWithEphemeral } from "./hpke.ts";
import { KEY_BYTES } from "./keys.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

// Project epochs, wraps and the wrap chain (specs/ygg1 §12).

export interface EpochKey {
  readonly epoch: number;
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
}

/** `sk_e` sealed to `pk_{e+1}`. */
export interface ChainEntry {
  readonly epoch: number;
  readonly key: Uint8Array;
}

/** A recipient's wrap of the newest epoch key, with the chain of earlier keys, newest first. */
export interface EpochWrap {
  readonly epoch: number;
  readonly key: Uint8Array;
  readonly chain: readonly ChainEntry[];
}

function checkEpoch(epoch: number): void {
  if (!isUint(epoch, 0xffff_ffff) || epoch < 1) throw invalidArgument("epoch out of range");
}

function epochKey(epoch: number, privateKey: Uint8Array): EpochKey {
  return { epoch, publicKey: publicKeyOf(privateKey), privateKey };
}

/** The key pair of epoch 1, created with the project. */
export function createProjectEpoch(): EpochKey {
  return epochKey(1, lib().randombytes_buf(KEY_BYTES));
}

/** `sk_e` sealed to the next epoch's public key. `ephemeralIkm` is for test vectors only. */
export function sealChainEntry(
  projectId: string,
  current: EpochKey,
  nextPublicKey: Uint8Array,
  ephemeralIkm?: Uint8Array,
): Promise<Uint8Array> {
  checkEpoch(current.epoch);
  const context = { purpose: "epoch-chain", subjectId: projectId, epoch: current.epoch };
  return sealKeyWithEphemeral(nextPublicKey, current.privateKey, context, ephemeralIkm);
}

/** The next epoch's key pair and the chain entry sealing the current key to it. */
export async function rotateEpoch(
  projectId: string,
  current: EpochKey,
): Promise<{ next: EpochKey; chainEntry: ChainEntry }> {
  checkEpoch(current.epoch + 1);
  const next = epochKey(current.epoch + 1, lib().randombytes_buf(KEY_BYTES));
  const key = await sealChainEntry(projectId, current, next.publicKey);
  return { next, chainEntry: { epoch: current.epoch, key } };
}

/** HPKE-wraps an epoch key to a member's or processor's X25519 key. */
export function wrapEpochKeyFor(
  projectId: string,
  key: EpochKey,
  recipientPublicKey: Uint8Array,
  ephemeralIkm?: Uint8Array,
): Promise<Uint8Array> {
  checkEpoch(key.epoch);
  const context = { purpose: "epoch-key", subjectId: projectId, epoch: key.epoch };
  return sealKeyWithEphemeral(recipientPublicKey, key.privateKey, context, ephemeralIkm);
}

/**
 * HPKE-wraps an epoch key to a full-project processor's X25519 key with purpose `bound-epoch-key`,
 * bound to the project's log root (§12.3, YGG1 1.1). `ephemeralIkm` is for test vectors only.
 */
export function wrapEpochKeyForProcessor(
  projectId: string,
  key: EpochKey,
  recipientPublicKey: Uint8Array,
  root: Uint8Array,
  ephemeralIkm?: Uint8Array,
): Promise<Uint8Array> {
  checkEpoch(key.epoch);
  const context = { purpose: "bound-epoch-key", subjectId: projectId, epoch: key.epoch, root };
  return sealKeyWithEphemeral(recipientPublicKey, key.privateKey, context, ephemeralIkm);
}

export interface OpenChainOptions {
  /**
   * The project's log root: the wrap is then a processor's (`bound-epoch-key`, bound to the
   * root) rather than a member's (`epoch-key`).
   */
  readonly root?: Uint8Array;
}

function checkPublished(
  key: EpochKey,
  epochs: ReadonlyMap<number, { readonly publicKey: Uint8Array }>,
): EpochKey {
  const published = epochs.get(key.epoch)?.publicKey;
  if (!published || !equalBytes(published, key.publicKey)) {
    throw rejected(`epoch ${key.epoch} key does not match its epoch record`);
  }
  return key;
}

/**
 * Opens a wrap and walks its chain (§12.4); with `options.root`, a processor's bound wrap. Every opened key is checked against `epochs`, the
 * public keys of the replayed log. Returns the keys by epoch.
 */
export async function openEpochChain(
  projectId: string,
  recipientPrivateKey: Uint8Array,
  wrap: EpochWrap,
  epochs: ReadonlyMap<number, { readonly publicKey: Uint8Array }>,
  options: OpenChainOptions = {},
): Promise<Map<number, EpochKey>> {
  checkEpoch(wrap.epoch);
  uuidToBytes(projectId);
  const { root } = options;
  let current = checkPublished(
    epochKey(
      wrap.epoch,
      await openKey(recipientPrivateKey, wrap.key, {
        purpose: root ? "bound-epoch-key" : "epoch-key",
        subjectId: projectId,
        epoch: wrap.epoch,
        ...(root ? { root } : {}),
      }),
    ),
    epochs,
  );
  const keys = new Map([[current.epoch, current]]);
  for (const entry of wrap.chain) {
    if (entry.epoch !== current.epoch - 1) throw malformed("chain entries out of order");
    const opened = await openKey(current.privateKey, entry.key, {
      purpose: "epoch-chain",
      subjectId: projectId,
      epoch: entry.epoch,
    });
    current = checkPublished(epochKey(entry.epoch, opened), epochs);
    keys.set(current.epoch, current);
  }
  return keys;
}

/** The epoch secret `S_e` (§12.2), input of `deriveObjectKey`. */
export function epochSecret(projectId: string, key: EpochKey): Promise<Uint8Array> {
  checkEpoch(key.epoch);
  requireLength(key.privateKey, KEY_BYTES, "epoch private key");
  const info = concat(ascii("YGG1 epoch-secret"), uuidToBytes(projectId), u32be(key.epoch));
  return hkdf(key.privateKey, new Uint8Array(), info);
}
