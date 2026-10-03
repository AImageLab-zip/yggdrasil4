/**
 * WP-12 spike: a decrypting `ygg:` image loader for Cornerstone3D. YGG1 containers are read with
 * HTTP Range requests, decrypted chunk by chunk into one ArrayBuffer, and handed to the DICOM
 * image loader as a Part 10 buffer. No Blob, File or object URL ever holds the plaintext.
 *
 * The spike decrypts on the main thread with a test key. In production the crypto worker owns
 * the keys and decrypts, then transfers the plaintext ArrayBuffer (docs/spikes/cs3d-loaders.md).
 */
import { imageLoader, type Types } from "@cornerstonejs/core";
import { prefetchPart10Instance, wadouri } from "@cornerstonejs/dicom-image-loader";
import {
  type AssetHeader,
  chunkSpan,
  chunksForRange,
  decryptChunk,
  HEADER_BYTES,
  parseAssetHeader,
} from "@yggdrasil/crypto";

export interface EncryptedAsset {
  readonly id: string;
  /** Where the YGG1 container is served (a presigned GET in production). */
  readonly url: string;
  /** The object key; in production it never leaves the crypto worker. */
  readonly key: Uint8Array;
}

/** Container bytes `[start, end)` by one Range request. */
async function fetchRange(url: string, start: number, end: number): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
  if (response.status !== 206) throw new Error(`range request answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== end - start) throw new Error("short range response");
  return bytes;
}

/** Random access to the plaintext of one YGG1 container. */
export class EncryptedReader {
  private constructor(
    private readonly asset: EncryptedAsset,
    readonly header: AssetHeader,
  ) {}

  static async open(asset: EncryptedAsset): Promise<EncryptedReader> {
    const header = await parseAssetHeader(await fetchRange(asset.url, 0, HEADER_BYTES));
    return new EncryptedReader(asset, header);
  }

  get length(): number {
    return this.header.plaintextLength;
  }

  /** Plaintext bytes `[start, end)`, fetching only the chunks that hold them. */
  async read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
    const { header, asset } = this;
    const out = new Uint8Array(end - start);
    if (end === start) return out;
    const { first, last } = chunksForRange(header, start, end);
    const base = chunkSpan(header, first).start;
    const sealed = await fetchRange(asset.url, base, chunkSpan(header, last).end);
    for (let index = first; index <= last; index++) {
      const span = chunkSpan(header, index);
      const plain = decryptChunk(
        asset.key,
        asset.id,
        header,
        index,
        sealed.subarray(span.start - base, span.end - base),
      );
      const chunkStart = index * header.chunkSize;
      const from = Math.max(start, chunkStart);
      const to = Math.min(end, chunkStart + plain.length);
      out.set(plain.subarray(from - chunkStart, to - chunkStart), from - start);
    }
    return out;
  }

  /** The whole plaintext, in an ArrayBuffer of exactly its length (transferable). */
  readAll(): Promise<Uint8Array<ArrayBuffer>> {
    return this.read(0, this.length);
  }
}

export const imageIdOf = (asset: EncryptedAsset): string => `ygg:${asset.id}`;

const assets = new Map<string, EncryptedAsset>();
const prefetched = new Map<string, Promise<void>>();

/**
 * Decrypts a DICOM instance and registers it with Cornerstone's metadata store, once per image
 * ID. Volumes need every instance's metadata before they can be created; stacks can rely on the
 * loader calling this lazily.
 */
export function prefetchInstance(asset: EncryptedAsset): Promise<void> {
  const imageId = imageIdOf(asset);
  assets.set(imageId, asset);
  let pending = prefetched.get(imageId);
  if (!pending) {
    pending = (async () => {
      const part10 = await (await EncryptedReader.open(asset)).readAll();
      await prefetchPart10Instance(imageId, part10.buffer);
    })();
    prefetched.set(imageId, pending);
  }
  return pending;
}

/** Registers the `ygg:` scheme. Image IDs are `ygg:<asset UUID>`. */
export function registerYggImageLoader(): void {
  imageLoader.registerImageLoader("ygg", (imageId: string, options?: Record<string, unknown>) => {
    const asset = assets.get(imageId);
    if (!asset) throw new Error(`unknown image ${imageId}`);
    const promise = prefetchInstance(asset).then(
      () => wadouri.loadImageFromNaturalizedMetadata(imageId, options).promise,
    );
    return { promise: promise as Promise<Types.IImage> };
  });
}
