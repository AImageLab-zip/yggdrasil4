/**
 * Reading encrypted assets (architecture §4.3, §4.7, §8). The page asks the API for presigned GETs
 * in batches and renews them before they expire, reads containers with HTTP Range requests (a
 * fixed number at a time), and has the crypto worker decrypt whole chunks, whose plaintext comes
 * back in transferred ArrayBuffers. Chunks decrypted for range reads stay in a bounded LRU cache in
 * page memory, cleared when the keys lock; whole-asset reads are not cached. Plaintext never goes into a Blob, a File or an object URL.
 *
 * Chunk geometry comes from the row (`size`, `chunkSize`); the container header, fetched once per
 * asset, is the authority: the worker refuses chunks that do not match it.
 *
 * The first read of a whole asset fetches the whole container and checks its SHA-256 against
 * the row (WebCrypto, off the main thread) before returning any of its plaintext: what storage
 * holds is what was uploaded and completed. Runs decrypt while the rest downloads; the result is
 * withheld until the digest matched. Range reads rely on each chunk's AEAD tag instead.
 */
import { queryOptions } from "@tanstack/react-query";
import { purgeViewers } from "@yggdrasil/cornerstone";
import { transfer } from "@yggdrasil/plugin-api/rpc";
import type { AssetMeta } from "@yggdrasil/specs";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED, keyWorker, onLock } from "../crypto/keys.ts";
import type { KeyService, ObjectKeyRef } from "../crypto/service.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { writtenByOf } from "./derived.ts";
import { underParent } from "./verify.ts";

export type AssetRow = Schemas["AssetOut"];

/**
 * What reading an asset needs from its row; a processor's asset (`sealed`) also its output
 * signature, which the worker verifies before decrypting (specs/ygg1 §6.2).
 */
export type AssetSource = Pick<AssetRow, "id" | "size" | "sha256" | "chunkSize" | "encMeta"> & {
  readonly signature?: string | null;
  /** Its job's statement hash, which a version 2 signature binds (YGG1 1.3 §6.2). */
  readonly statementHash?: string | null;
};

/** A downloaded container whose SHA-256 is not the one its row records. */
export class AssetIntegrityError extends Error {
  readonly assetId: string;

  constructor(assetId: string) {
    super(`asset ${assetId} does not match its recorded SHA-256`);
    this.name = "AssetIntegrityError";
    this.assetId = assetId;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

const HEADER_BYTES = 37;
const TAG_BYTES = 16;
/** The API's batch limit for download URLs. */
const MAX_DOWNLOADS = 1000;
/** Times a failed Range request is tried again, after 0.5 s, then 1 s. */
const FETCH_RETRIES = 2;
const pause = (retry: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, 500 * 2 ** retry));

export interface AssetGeometry {
  readonly chunkSize: number;
  readonly chunkCount: number;
  readonly plaintextLength: number;
}

/** Chunk count and plaintext length of a container of `size` bytes (specs/ygg1 §3). */
export function assetGeometry({ size, chunkSize }: Pick<AssetRow, "size" | "chunkSize">) {
  const sealed = size - HEADER_BYTES;
  const chunkCount = Math.max(1, Math.ceil(sealed / (chunkSize + TAG_BYTES)));
  const plaintextLength = sealed - chunkCount * TAG_BYTES;
  if (sealed < TAG_BYTES || plaintextLength > chunkCount * chunkSize) {
    throw new Error(`no container has ${size} bytes`);
  }
  return { chunkSize, chunkCount, plaintextLength } satisfies AssetGeometry;
}

/** Container bytes `[start, end)` of chunk `index`. */
export function chunkRange(geometry: AssetGeometry, index: number) {
  const { chunkSize, chunkCount, plaintextLength } = geometry;
  const start = HEADER_BYTES + index * (chunkSize + TAG_BYTES);
  const plain = index < chunkCount - 1 ? chunkSize : plaintextLength - index * chunkSize;
  return { start, end: start + plain + TAG_BYTES };
}

function keyRef(asset: AssetSource): ObjectKeyRef {
  const { epoch, keyMode, sealedKey } = asset.encMeta;
  return {
    id: asset.id,
    epoch,
    keyMode,
    sealedKey: sealedKey ? base64Bytes(sealedKey) : null,
    signature: asset.signature ? base64Bytes(asset.signature) : null,
    statementHash: asset.statementHash ? base64Bytes(asset.statementHash) : null,
  };
}

function base64Bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export interface LoaderOptions {
  /** Bytes of decrypted chunks kept in memory (default 256 MiB). */
  readonly cacheBytes?: number;
  /** Range requests in flight at once (default 6). */
  readonly concurrency?: number;
  /** Chunks fetched by one Range request at most (default 64, 4 MiB). */
  readonly runChunks?: number;
  /** URLs are renewed this long before they expire (default 30 s). */
  readonly renewBeforeMs?: number;
}

interface Presigned {
  readonly url: string;
  readonly expiresAt: number;
}

export class AssetLoader {
  readonly projectId: string;
  private readonly cacheBytes: number;
  private readonly concurrency: number;
  private readonly runChunks: number;
  private readonly renewBeforeMs: number;
  private readonly urls = new Map<string, Presigned>();
  private readonly wanted = new Map<string, PromiseWithResolvers<Presigned>>();
  private readonly headers = new Map<string, Promise<Uint8Array>>();
  private readonly chunks = new Map<string, Uint8Array>();
  private readonly inflight = new Map<string, Promise<Uint8Array>>();
  /** Assets whose whole container matched its row's SHA-256 since the last `clear`. */
  private readonly verified = new Set<string>();
  private readonly waiting: (() => void)[] = [];
  private cached = 0;
  private active = 0;
  /** Increases on `clear`, so chunks decrypted before a lock are not kept after it. */
  private generation = 0;

  constructor(projectId: string, options: LoaderOptions = {}) {
    this.projectId = projectId;
    this.cacheBytes = options.cacheBytes ?? 256 * 1024 * 1024;
    this.concurrency = options.concurrency ?? 6;
    this.runChunks = options.runChunks ?? 64;
    this.renewBeforeMs = options.renewBeforeMs ?? 30_000;
  }

  /** Plaintext bytes `[start, end)` of an asset, fetching and decrypting only missing chunks. */
  async read(asset: AssetSource, start = 0, end?: number): Promise<Uint8Array<ArrayBuffer>> {
    const geometry = assetGeometry(asset);
    const stop = end ?? geometry.plaintextLength;
    if (start < 0 || stop > geometry.plaintextLength || stop < start) {
      throw new RangeError(`[${start}, ${stop}) is outside the plaintext`);
    }
    if (start === 0 && stop === geometry.plaintextLength && !this.verified.has(asset.id)) {
      return this.readVerified(asset, geometry);
    }
    // Whole reads are not cached: the caller holds the whole plaintext.
    const keep = !(start === 0 && stop === geometry.plaintextLength);
    const out = new Uint8Array(stop - start);
    if (stop === start) return out;
    const first = Math.floor(start / geometry.chunkSize);
    const last = Math.floor((stop - 1) / geometry.chunkSize);
    const pending: Promise<Uint8Array>[] = [];
    let run: number[] = [];
    const flush = () => {
      if (run.length > 0) pending.push(...this.fetchRun(asset, geometry, run, keep));
      run = [];
    };
    for (let index = first; index <= last; index++) {
      const key = `${asset.id}:${index}`;
      const known = this.recall(key) ?? this.inflight.get(key);
      if (known) {
        flush();
        pending.push(Promise.resolve(known));
      } else {
        run.push(index);
        if (run.length === this.runChunks) flush();
      }
    }
    flush();
    const plain = await Promise.all(pending);
    for (const [offset, chunk] of plain.entries()) {
      const chunkStart = (first + offset) * geometry.chunkSize;
      const from = Math.max(start, chunkStart);
      const to = Math.min(stop, chunkStart + chunk.length);
      out.set(chunk.subarray(from - chunkStart, to - chunkStart), from - start);
    }
    return out;
  }

  /** Drops every decrypted chunk (the keys locked) and the URLs. */
  clear(): void {
    this.generation++;
    this.verified.clear();
    this.chunks.clear();
    this.cached = 0;
    this.urls.clear();
    this.headers.clear();
  }

  /**
   * The whole plaintext of an asset, from the whole container: its SHA-256 must be the row's
   * (`AssetIntegrityError` otherwise) before any of it is returned. The asset then counts as
   * verified, so later reads of it go by range. Like every whole read, it is not cached:
   * the caller holds the whole plaintext, and the viewers drop it once decoded, so a cached copy
   * would keep an open series in memory twice.
   *
   * Each Range response is copied into one container buffer as it arrives and handed (transferred)
   * to the crypto worker at once, so runs decrypt while others download. Once every response is
   * in, WebCrypto's native SHA-256 hashes the container off the main thread (a pure-JS hash of a
   * 55 MB container took ~0.5 s and froze the page). Decryption runs alongside, but the plaintext
   * is withheld until the digest matched: a mismatch is an `AssetIntegrityError` even when a
   * chunk also fails its tag, and nothing decrypted reaches the caller.
   */
  private async readVerified(
    asset: AssetSource,
    geometry: AssetGeometry,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const generation = this.generation;
    const ref = keyRef(asset);
    const whole = new Uint8Array(asset.size);
    const runs: number[] = [];
    for (let first = 0; first < geometry.chunkCount; first += this.runChunks) runs.push(first);
    const runEnd = (first: number) => Math.min(first + this.runChunks, geometry.chunkCount);
    // A container of one run (a slice of a series, most pictures) comes in one request, the
    // header with it; a larger one as its header and its runs.
    const single = runs.length === 1 ? this.fetchRange(asset, 0, asset.size) : undefined;
    const header = (
      single
        ? single.then((bytes) => bytes.slice(0, HEADER_BYTES))
        : this.fetchRange(asset, 0, HEADER_BYTES)
    ).then((bytes) => {
      whole.set(bytes);
      return bytes;
    });
    const out = new Uint8Array(geometry.plaintextLength);
    const sealed = runs.map(async (first) => {
      const start = chunkRange(geometry, first).start;
      const end = chunkRange(geometry, runEnd(first) - 1).end;
      const bytes = single
        ? (await single).slice(start, end)
        : await this.fetchRange(asset, start, end);
      whole.set(bytes, start);
      return { first, bytes };
    });
    const decrypted = Promise.all(
      sealed.map(async (run) => {
        const [opened, { first, bytes }] = await Promise.all([header, run]);
        const plain = await keyWorker().decryptChunks(
          this.projectId,
          ref,
          opened,
          first,
          transfer(bytes, [bytes.buffer]),
        );
        out.set(plain, first * geometry.chunkSize);
      }),
    );
    // Settled below, after the digest: a rejection here must not go unhandled meanwhile.
    decrypted.catch(() => undefined);
    const [opened] = await Promise.all([header, ...sealed]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", whole));
    if (!sameBytes(digest, base64Bytes(asset.sha256))) {
      throw new AssetIntegrityError(asset.id);
    }
    await decrypted;
    if (generation === this.generation) {
      this.verified.add(asset.id);
      if (!this.headers.has(asset.id)) this.headers.set(asset.id, Promise.resolve(opened));
    }
    return out;
  }

  /**
   * Fetches and decrypts consecutive chunks with one Range request; one promise per chunk. The
   * chunks go into the cache with `keep`.
   */
  private fetchRun(asset: AssetSource, geometry: AssetGeometry, indices: number[], keep: boolean) {
    const first = indices[0] ?? 0;
    const start = chunkRange(geometry, first).start;
    const end = chunkRange(geometry, first + indices.length - 1).end;
    const generation = this.generation;
    const decrypted = (async () => {
      const [header, sealed] = await Promise.all([
        this.header(asset),
        this.fetchRange(asset, start, end),
      ]);
      const plain = await keyWorker().decryptChunks(
        this.projectId,
        keyRef(asset),
        header,
        first,
        transfer(sealed, [sealed.buffer]),
      );
      return indices.map((index, n) => {
        const chunk = plain.slice(n * geometry.chunkSize, (n + 1) * geometry.chunkSize);
        if (keep && generation === this.generation) this.remember(`${asset.id}:${index}`, chunk);
        return chunk;
      });
    })();
    return indices.map((index, n) => {
      const key = `${asset.id}:${index}`;
      const chunk = decrypted.then((chunks) => chunks[n] ?? new Uint8Array());
      this.inflight.set(key, chunk);
      void chunk.then(
        () => this.inflight.delete(key),
        () => this.inflight.delete(key),
      );
      return chunk;
    });
  }

  /** The container's 37 header bytes, fetched once per asset. */
  header(asset: AssetSource): Promise<Uint8Array> {
    let header = this.headers.get(asset.id);
    if (!header) {
      header = this.fetchRange(asset, 0, HEADER_BYTES);
      this.headers.set(asset.id, header);
      header.catch(() => this.headers.delete(asset.id));
    }
    return header;
  }

  /**
   * Container bytes `[start, end)` by one Range request; an expired URL is renewed once, and a
   * lost connection or a storage error (5xx) is tried again after a pause, up to
   * {@link FETCH_RETRIES} times, so one dropped request does not fail a whole series.
   */
  private async fetchRange(asset: AssetSource, start: number, end: number): Promise<Uint8Array> {
    await this.slot();
    try {
      let renewed = false;
      for (let retry = 0; ; retry++) {
        const { url } = await this.url(asset.id);
        let response: Response;
        try {
          response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
        } catch (error) {
          if (retry >= FETCH_RETRIES) throw error;
          await pause(retry);
          continue;
        }
        if (response.status === 403 && !renewed) {
          renewed = true;
          this.urls.delete(asset.id);
          continue;
        }
        if (response.status >= 500 && retry < FETCH_RETRIES) {
          await pause(retry);
          continue;
        }
        if (response.status !== 206) throw new Error(`range request answered ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== end - start) throw new Error("short range response");
        return bytes;
      }
    } finally {
      this.release();
    }
  }

  private async slot(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  /**
   * Asks for the download URLs of a series' assets up front, in one API call per
   * {@link MAX_DOWNLOADS}: reads then find them known instead of asking a few at a time as the
   * viewer's requests free their slots. A failure here is the reads' to report.
   */
  presign(assetIds: readonly string[]): void {
    for (const id of assetIds) this.url(id).catch(() => undefined);
  }

  /** A presigned GET for the asset; requests made in the same task share one API call. */
  private url(assetId: string): Promise<Presigned> {
    const known = this.urls.get(assetId);
    if (known && known.expiresAt - Date.now() > this.renewBeforeMs) return Promise.resolve(known);
    let wanted = this.wanted.get(assetId);
    if (!wanted) {
      wanted = Promise.withResolvers();
      if (this.wanted.size === 0) setTimeout(() => void this.requestUrls(), 0);
      this.wanted.set(assetId, wanted);
    }
    return wanted.promise;
  }

  private async requestUrls(): Promise<void> {
    const batch = [...this.wanted].slice(0, MAX_DOWNLOADS);
    for (const [id] of batch) this.wanted.delete(id);
    if (this.wanted.size > 0) setTimeout(() => void this.requestUrls(), 0);
    try {
      const { expiresAt, downloads } = unwrap(
        await api.POST("/v1/projects/{project_id}/assets/downloads", {
          params: { path: { project_id: this.projectId } },
          body: { ids: batch.map(([id]) => id) },
        }),
      );
      const expires = Date.parse(expiresAt);
      const urls = new Map(downloads.map(({ id, url }) => [id, { url, expiresAt: expires }]));
      for (const [id, wanted] of batch) {
        const presigned = urls.get(id);
        if (presigned) {
          this.urls.set(id, presigned);
          wanted.resolve(presigned);
        } else {
          wanted.reject(new Error(`no download URL for asset ${id}`));
        }
      }
    } catch (error) {
      for (const [, wanted] of batch) wanted.reject(error);
    }
  }

  private recall(key: string): Uint8Array | undefined {
    const chunk = this.chunks.get(key);
    if (chunk) {
      this.chunks.delete(key);
      this.chunks.set(key, chunk);
    }
    return chunk;
  }

  private remember(key: string, chunk: Uint8Array): void {
    const previous = this.chunks.get(key);
    if (previous) this.cached -= previous.length;
    this.chunks.delete(key);
    this.chunks.set(key, chunk);
    this.cached += chunk.length;
    for (const [oldest, bytes] of this.chunks) {
      if (this.cached <= this.cacheBytes) break;
      this.chunks.delete(oldest);
      this.cached -= bytes.length;
    }
  }
}

/** A container's 37 header bytes (`AssetLoader.header`, or a test's). */
export type HeaderOf = (asset: AssetSource) => Promise<Uint8Array>;

/**
 * Checks processors' assets (`sealed`) before their keys are granted to a job or an export
 * (review finding R1-L7): the worker verifies the output signature over each sealed key and the
 * container's header, as before a member reads one, and only then grants it. Returns why each
 * asset that did not verify was refused, by ID; members' assets (`derived`) are not checked.
 * `writer`: the processor whose verified payload names the assets, which must have signed them
 * (review finding R2-I2); none when a member's payload names them.
 */
export async function checkOutputs(
  projectId: string,
  assets: readonly AssetSource[],
  worker: Pick<KeyService, "verifyOutputs"> = keyWorker(),
  headerOf: HeaderOf = (asset) => assetLoader(projectId).header(asset),
  writer?: string,
): Promise<Map<string, string>> {
  const refused = new Map<string, string>();
  const sealed = assets.filter((asset) => asset.encMeta.keyMode === "sealed");
  const checked: { asset: ObjectKeyRef; header: Uint8Array; writer?: string }[] = [];
  for (const asset of sealed) {
    try {
      checked.push({
        asset: keyRef(asset),
        header: await headerOf(asset),
        ...(writer !== undefined && { writer }),
      });
    } catch {
      refused.set(asset.id, "unreadable");
    }
  }
  if (checked.length === 0) return refused;
  for (const result of await worker.verifyOutputs(projectId, checked)) {
    if ("error" in result) refused.set(result.id, result.error);
  }
  return refused;
}

const loaders = new Map<string, AssetLoader>();

onLock(() => {
  for (const loader of loaders.values()) loader.clear();
  loaders.clear();
  // Decoded images and decrypted DICOM instances the viewers hold.
  purgeViewers();
});

/** The asset loader of a project (one per project and tab). */
export function assetLoader(projectId: string): AssetLoader {
  let loader = loaders.get(projectId);
  if (!loader) {
    loader = new AssetLoader(projectId);
    loaders.set(projectId, loader);
  }
  return loader;
}

/** An asset's plaintext size from its container's (none for a row that is not a container). */
export function plaintextSize(row: Parameters<typeof assetGeometry>[0]): { size?: number } {
  try {
    return { size: assetGeometry(row).plaintextLength };
  } catch {
    return {};
  }
}

export interface SeriesAsset {
  readonly row: AssetRow;
  readonly meta: AssetMeta;
}

export interface SeriesAssets {
  readonly assets: readonly SeriesAsset[];
  /** Complete assets whose metadata did not decrypt or validate, with the error code. */
  readonly unreadable: readonly { readonly row: AssetRow; readonly error: string }[];
}

/** A series' complete assets with their decrypted metadata. */
export const seriesAssetsQuery = (projectId: string, seriesId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "series", seriesId, "assets"],
    queryFn: async ({ client }): Promise<SeriesAssets> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const rows: AssetRow[] = [];
      let cursor: string | undefined;
      do {
        const page = unwrap(
          await api.GET("/v1/projects/{project_id}/assets", {
            params: { path: { project_id: projectId }, query: { seriesId, cursor, limit: 1000 } },
          }),
        );
        rows.push(
          // Only rows filed under this series (review finding G2-M3): a row the server lists
          // here with another parent column is not this series' image, whatever it is.
          ...underParent("asset", page.items, seriesId).filter((row) => row.state === "complete"),
        );
        cursor = page.next ?? undefined;
      } while (cursor);
      // Opened against the series asked for, never the rows' own column: an asset its writer
      // sealed under another series (another patient's image, listed here) does not open.
      const encrypted = rows.map((row) => ({
        id: row.id,
        parentId: seriesId,
        encMeta: row.encMeta,
        writtenBy: writtenByOf(row),
      }));
      const opened =
        rows.length > 0 ? await keyWorker().openRows(projectId, "asset", encrypted) : [];
      const assets: SeriesAsset[] = [];
      const unreadable: { row: AssetRow; error: string }[] = [];
      for (const [n, result] of opened.entries()) {
        const row = rows[n];
        if (!row) continue;
        if ("error" in result) unreadable.push({ row, error: result.error });
        else if (result.meta.kind === "asset") assets.push({ row, meta: result.meta });
      }
      return { assets, unreadable };
    },
    staleTime: 60_000,
  });
