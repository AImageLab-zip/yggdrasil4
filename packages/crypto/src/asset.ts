import { sha256 as sha256Stream } from "@noble/hashes/sha2.js";
import {
  ascii,
  concat,
  isUint,
  readU32be,
  readU64be,
  requireLength,
  sha256,
  u8,
  u32be,
  u64be,
} from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import { KEY_BYTES, type KeyMode } from "./keys.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

// The asset container of specs/ygg1 §3.

export const MAGIC = ascii("YGG1");
export const VERSION = 1;
export const CHUNK_SIZE = 65536;
export const TAG_BYTES = 16;
export const HEADER_BYTES = 37;
export const NONCE_PREFIX_BYTES = 15;
export const MAX_EPOCH = 0xffff_ffff;
export const MAX_PLAINTEXT_LENGTH = Number.MAX_SAFE_INTEGER;

const KEY_MODE_CODES: Record<KeyMode, number> = { derived: 1, sealed: 2 };

export interface AssetHeader {
  /** The 37 header bytes. */
  readonly bytes: Uint8Array;
  /** SHA-256 of `bytes`, bound into every chunk's AAD. */
  readonly hash: Uint8Array;
  readonly keyMode: KeyMode;
  readonly epoch: number;
  readonly chunkSize: number;
  readonly plaintextLength: number;
  readonly noncePrefix: Uint8Array;
  readonly chunkCount: number;
  /** Exact container size: header, then every sealed chunk. */
  readonly containerLength: number;
}

export interface AssetParams {
  readonly key: Uint8Array;
  readonly assetId: string;
  readonly epoch: number;
  readonly keyMode: KeyMode;
  /** Must be known up front: the header records it. */
  readonly plaintextLength: number;
}

function chunkCountFor(plaintextLength: number): number {
  return Math.max(1, Math.ceil(plaintextLength / CHUNK_SIZE));
}

function chunkPlaintextLength(header: AssetHeader, index: number): number {
  return index < header.chunkCount - 1
    ? header.chunkSize
    : header.plaintextLength - (header.chunkCount - 1) * header.chunkSize;
}

async function headerFrom(bytes: Uint8Array): Promise<AssetHeader> {
  if (bytes.length < HEADER_BYTES) {
    throw malformed("container shorter than its header");
  }
  const raw = bytes.slice(0, HEADER_BYTES);
  for (let i = 0; i < MAGIC.length; i++) {
    if (raw[i] !== MAGIC[i]) throw malformed("bad magic");
  }
  if (raw[4] !== VERSION) throw malformed(`unsupported container version ${raw[4]}`);
  const keyMode = raw[5] === 1 ? "derived" : raw[5] === 2 ? "sealed" : undefined;
  if (keyMode === undefined) throw malformed(`unknown key mode ${raw[5]}`);
  const epoch = readU32be(raw, 6);
  if (epoch < 1) throw malformed("epoch out of range");
  const chunkSize = readU32be(raw, 10);
  if (chunkSize !== CHUNK_SIZE) throw malformed(`unsupported chunk size ${chunkSize}`);
  const length = readU64be(raw, 14);
  if (length > BigInt(MAX_PLAINTEXT_LENGTH)) throw malformed("plaintext length out of range");
  const plaintextLength = Number(length);
  const chunkCount = chunkCountFor(plaintextLength);
  return {
    bytes: raw,
    hash: await sha256(raw),
    keyMode,
    epoch,
    chunkSize,
    plaintextLength,
    noncePrefix: raw.slice(22, HEADER_BYTES),
    chunkCount,
    containerLength: HEADER_BYTES + plaintextLength + chunkCount * TAG_BYTES,
  };
}

/** Parses and checks the header at the start of `bytes` (at least its first 37 bytes). */
export function parseAssetHeader(bytes: Uint8Array): Promise<AssetHeader> {
  return headerFrom(bytes);
}

/** Container byte range `[start, end)` of chunk `index`, for an HTTP Range request. */
export function chunkSpan(header: AssetHeader, index: number): { start: number; end: number } {
  if (!isUint(index, header.chunkCount - 1)) throw malformed("chunk index out of range");
  const start = HEADER_BYTES + index * (header.chunkSize + TAG_BYTES);
  return { start, end: start + chunkPlaintextLength(header, index) + TAG_BYTES };
}

/** Chunk indices `[first, last]` holding the plaintext range `[start, end)`; `end > start`. */
export function chunksForRange(
  header: AssetHeader,
  start: number,
  end: number,
): { first: number; last: number } {
  if (!isUint(start, header.plaintextLength) || !isUint(end, header.plaintextLength)) {
    throw invalidArgument("range outside the plaintext");
  }
  if (end <= start) throw invalidArgument("empty range");
  return {
    first: Math.floor(start / header.chunkSize),
    last: Math.floor((end - 1) / header.chunkSize),
  };
}

function nonceAndAad(
  header: AssetHeader,
  assetId: Uint8Array,
  index: number,
): { nonce: Uint8Array; aad: Uint8Array } {
  const last = u8(index === header.chunkCount - 1 ? 1 : 0);
  const position = concat(u64be(index), last);
  return {
    nonce: concat(header.noncePrefix, position),
    aad: concat(MAGIC, header.hash, assetId, position),
  };
}

/** Decrypts one sealed chunk fetched by range (§3.4). */
export function decryptChunk(
  key: Uint8Array,
  assetId: string,
  header: AssetHeader,
  index: number,
  sealedChunk: Uint8Array,
): Uint8Array {
  requireLength(key, KEY_BYTES, "key");
  const id = uuidToBytes(assetId);
  const span = chunkSpan(header, index);
  if (sealedChunk.length !== span.end - span.start) throw malformed("wrong chunk length");
  const { nonce, aad } = nonceAndAad(header, id, index);
  try {
    return lib().crypto_aead_xchacha20poly1305_ietf_decrypt(null, sealedChunk, aad, nonce, key);
  } catch {
    throw authenticationFailed(`chunk ${index} failed authentication`);
  }
}

/** Decrypts a whole container; returns all of the plaintext or throws. */
export async function decryptAsset(
  key: Uint8Array,
  assetId: string,
  container: Uint8Array,
): Promise<Uint8Array> {
  requireLength(key, KEY_BYTES, "key");
  uuidToBytes(assetId);
  const header = await headerFrom(container);
  if (container.length !== header.containerLength) throw malformed("wrong container length");
  const out = new Uint8Array(header.plaintextLength);
  for (let index = 0; index < header.chunkCount; index++) {
    const { start, end } = chunkSpan(header, index);
    const plaintext = decryptChunk(key, assetId, header, index, container.subarray(start, end));
    out.set(plaintext, index * header.chunkSize);
  }
  return out;
}

/** Seals chunk `index` with an explicit last flag. Exported for test-vector generation only. */
export function sealChunk(
  key: Uint8Array,
  assetId: Uint8Array,
  header: AssetHeader,
  index: number,
  last: boolean,
  plaintext: Uint8Array,
): Uint8Array {
  const position = concat(u64be(index), u8(last ? 1 : 0));
  return lib().crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    concat(MAGIC, header.hash, assetId, position),
    null,
    concat(header.noncePrefix, position),
    key,
  );
}

/** Builds the 37 header bytes. Exported for test-vector generation only. */
export function buildHeader(
  keyMode: KeyMode,
  epoch: number,
  plaintextLength: number,
  noncePrefix: Uint8Array,
): Uint8Array {
  return concat(
    MAGIC,
    u8(VERSION),
    u8(KEY_MODE_CODES[keyMode]),
    u32be(epoch),
    u32be(CHUNK_SIZE),
    u64be(plaintextLength),
    noncePrefix,
  );
}

/** A checked header for a new asset. */
function newHeader(
  keyMode: KeyMode,
  epoch: number,
  plaintextLength: number,
  noncePrefix: Uint8Array,
): Promise<AssetHeader> {
  requireLength(noncePrefix, NONCE_PREFIX_BYTES, "nonce prefix");
  if (!isUint(epoch, MAX_EPOCH) || epoch < 1) throw invalidArgument("epoch out of range");
  if (!(keyMode in KEY_MODE_CODES)) throw invalidArgument("unknown key mode");
  if (!isUint(plaintextLength, MAX_PLAINTEXT_LENGTH)) {
    throw invalidArgument("plaintext length out of range");
  }
  return headerFrom(buildHeader(keyMode, epoch, plaintextLength, noncePrefix));
}

/** `encryptAsset` with a caller-chosen nonce prefix. For test vectors only: never reuse a prefix. */
export async function* encryptAssetWithPrefix(
  params: AssetParams,
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  noncePrefix: Uint8Array,
): AsyncGenerator<Uint8Array, void, undefined> {
  const { key, epoch, keyMode, plaintextLength } = params;
  requireLength(key, KEY_BYTES, "key");
  const assetId = uuidToBytes(params.assetId);
  const header = await newHeader(keyMode, epoch, plaintextLength, noncePrefix);
  yield header.bytes;

  const last = header.chunkCount - 1;
  const buffer = new Uint8Array(CHUNK_SIZE);
  let filled = 0;
  let index = 0;
  let received = 0;
  for await (const block of source) {
    received += block.length;
    if (received > plaintextLength) throw invalidArgument("plaintext longer than declared");
    let offset = 0;
    while (offset < block.length) {
      const take = Math.min(CHUNK_SIZE - filled, block.length - offset);
      buffer.set(block.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      // A full chunk is sealed at once unless it is the last one, which waits for the end.
      if (filled === CHUNK_SIZE && index < last) {
        yield sealChunk(key, assetId, header, index, false, buffer);
        index++;
        filled = 0;
      }
    }
  }
  if (received !== plaintextLength) throw invalidArgument("plaintext shorter than declared");
  yield sealChunk(key, assetId, header, last, true, buffer.subarray(0, filled));
}

/**
 * Encrypts an asset as it streams in (§3.5). Yields the header, then each sealed chunk, holding at
 * most one chunk of plaintext. The source must deliver exactly `plaintextLength` bytes.
 */
export function encryptAsset(
  params: AssetParams,
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): AsyncGenerator<Uint8Array, void, undefined> {
  return encryptAssetWithPrefix(params, source, lib().randombytes_buf(NONCE_PREFIX_BYTES));
}

/**
 * The header of a new asset with a random nonce prefix, for encrypting it chunk by chunk
 * (`encryptChunk`). Keep the header for the asset's whole upload: sealing a chunk again under it
 * gives the same bytes, so any range of the container can be produced again.
 */
export function newAssetHeader(
  keyMode: KeyMode,
  epoch: number,
  plaintextLength: number,
): Promise<AssetHeader> {
  return newHeader(keyMode, epoch, plaintextLength, lib().randombytes_buf(NONCE_PREFIX_BYTES));
}

/**
 * Seals chunk `index` of an asset (§3.5). `plaintext` is exactly that chunk's plaintext; the
 * result is the container's bytes at `chunkSpan(header, index)`.
 */
export function encryptChunk(
  key: Uint8Array,
  assetId: string,
  header: AssetHeader,
  index: number,
  plaintext: Uint8Array,
): Uint8Array {
  requireLength(key, KEY_BYTES, "key");
  const id = uuidToBytes(assetId);
  if (!isUint(index, header.chunkCount - 1)) throw invalidArgument("chunk index out of range");
  if (plaintext.length !== chunkPlaintextLength(header, index)) {
    throw invalidArgument("wrong chunk plaintext length");
  }
  return sealChunk(key, id, header, index, index === header.chunkCount - 1, plaintext);
}

/**
 * SHA-256 of the container that `plaintext` (the asset's whole plaintext) encrypts to under
 * `header`, computed one sealed chunk at a time: an upload declares it before sending any byte.
 */
export function containerDigest(
  key: Uint8Array,
  assetId: string,
  header: AssetHeader,
  plaintext: Uint8Array,
): Uint8Array {
  if (plaintext.length !== header.plaintextLength) throw invalidArgument("wrong plaintext length");
  const digest = sha256Stream.create().update(header.bytes);
  for (let index = 0; index < header.chunkCount; index++) {
    const start = index * header.chunkSize;
    const chunk = plaintext.subarray(start, start + chunkPlaintextLength(header, index));
    digest.update(encryptChunk(key, assetId, header, index, chunk));
  }
  return digest.digest();
}
