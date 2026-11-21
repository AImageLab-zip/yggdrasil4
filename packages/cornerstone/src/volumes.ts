/**
 * Cornerstone volumes for the volume viewer (`specs/geometry/volume-v1.md`,
 * docs/architecture.md §11):
 *
 * - a DICOM series becomes a streaming volume over its `ygg:` images (the frames of enhanced
 *   multi-frame instances included). Its layout comes from the assets' metadata (the loader
 *   describes the planes of instances not yet downloaded), so only the first, middle and last
 *   instances are fetched before the views appear; the others stream in.
 * - a NIfTI or NRRD file is decrypted, read in `volume.worker.ts` and becomes a local volume.
 */
import {
  cache,
  Enums,
  imageLoadPoolManager,
  metaData,
  type Types,
  volumeLoader,
} from "@cornerstonejs/core";
import type { ViewerAsset, ViewerData } from "@yggdrasil/plugin-api";
import type { VolumeGeometry } from "@yggdrasil/specs";
import { dicomVolume, type NotAVolume } from "./geometry.ts";
import {
  baseImageId,
  imageIdOf,
  prefetchInstance,
  registerSource,
  releaseAsset,
  uncacheImage,
} from "./loader.ts";
import type { VolumeReply, VolumeRequest } from "./volume.worker.ts";
import { readVolumeLayout } from "./volumeFile.ts";

export interface Volume {
  readonly volumeId: string;
  /** The series' canonical geometry (`specs/geometry/volume-v1.md`), computed by our code. */
  readonly geometry: VolumeGeometry;
  /** The DICOM Modality; undefined for NIfTI and NRRD, which do not record one. */
  readonly modality?: string;
  /**
   * The values are Hounsfield units: a DICOM CT series, or a NIfTI or NRRD file whose voxels read
   * as such (`voxelRange`). CT window presets and the 3D view's bone window apply.
   */
  readonly hounsfield: boolean;
  /**
   * The initial window of a NIfTI or NRRD file (DICOM has its own): its value range on CT, else
   * the 1st to 99th percentile of its values.
   */
  readonly range?: Types.VOIRange;
  /**
   * The volume's value range, its highest value less its lowest (undefined: not known yet, as
   * while DICOM slices stream in): region grow's tolerance follows it on images that are not a CT.
   */
  readonly span: () => number | undefined;
  /** How many volumes the file holds (a 4D NIfTI file's, volume-v1.md §7); 1 for DICOM. */
  readonly volumes: number;
  /** Settles once every slice is in (DICOM slices stream in after the views appear). */
  readonly loaded: Promise<void>;
  /**
   * Requests again only the slices that failed to load (a lost connection), once the others are
   * in. Settles when they have been tried; undefined when none is missing or slices still stream
   * in. Local (NIfTI, NRRD) volumes load whole and have none to retry.
   */
  refetch?(): Promise<void> | undefined;
  /** Drops the volume, its images and the decrypted instances. */
  release(): void;
  /**
   * Releases the volume and keeps it from the next viewer: its views failed after it loaded, so
   * the next attempt loads it afresh. It goes once no viewer holds it.
   */
  discard(): void;
}

export type VolumeErrorCode = NotAVolume | "format" | "unsupported" | "geometry";

export class VolumeLoadError extends Error {
  constructor(readonly code: VolumeErrorCode) {
    super(`not a volume: ${code}`);
    this.name = "VolumeLoadError";
  }
}

let volumes = 0;

/** How long a volume no viewer shows is kept, for the viewer of another layout to take it. */
export const KEEP_VOLUME_MS = 30_000;

/**
 * Volumes loaded, by series assets and volume, with how many viewers hold each: a layout change
 * (mpr to mpr-3d) or a hanging protocol's cells take the volume already decrypted rather than
 * reading it again. One no viewer holds is released after `KEEP_VOLUME_MS`, when another volume
 * starts loading, or when the keys lock ({@link forgetVolumeFiles}). Plaintext in memory only.
 */
const shared = new Map<
  string,
  {
    readonly promise: Promise<Volume>;
    users: number;
    timer?: ReturnType<typeof setTimeout>;
    /** Taken out of the map by a failed viewer: released when its last viewer is. */
    discarded?: boolean;
  }
>();

function drop(key: string): void {
  const entry = shared.get(key);
  if (!entry) return;
  shared.delete(key);
  clearTimeout(entry.timer);
  void entry.promise.then(
    (volume) => volume.release(),
    () => undefined,
  );
}

/**
 * Loads a series' assets (one volume: the assets of one of a DICOM series' volumes, or `volume`
 * of a 4D NIfTI file, volume-v1.md §7) for display, or takes it from a viewer that loaded it.
 * Each caller releases its own; the volume goes once the last has and a while has passed.
 */
export async function loadVolume(
  assets: ViewerData["assets"],
  read: ViewerData["read"],
  volume = 0,
): Promise<Volume> {
  const key = `${assets.map(({ id }) => id).join(",")}#${volume}`;
  let entry = shared.get(key);
  if (!entry) {
    // Another volume: the ones no viewer holds go now rather than after their delay.
    for (const [other, held] of shared) if (held.users === 0) drop(other);
    entry = { promise: loadFresh(assets, read, volume), users: 0 };
    shared.set(key, entry);
  }
  const held = entry;
  clearTimeout(held.timer);
  held.users++;
  let loaded: Volume;
  try {
    loaded = await held.promise;
  } catch (error) {
    if (shared.get(key) === held) shared.delete(key);
    throw error;
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.users--;
    if (held.users > 0) return;
    if (held.discarded) {
      loaded.release();
      return;
    }
    if (shared.get(key) !== held) return;
    held.timer = setTimeout(() => {
      if (held.users === 0 && shared.get(key) === held) drop(key);
    }, KEEP_VOLUME_MS);
  };
  return {
    ...loaded,
    release,
    discard() {
      if (released) return;
      if (shared.get(key) === held) {
        shared.delete(key);
        held.discarded = true;
      }
      release();
    },
  };
}

async function loadFresh(
  assets: ViewerData["assets"],
  read: ViewerData["read"],
  volume: number,
): Promise<Volume> {
  const [first] = assets;
  if (first?.meta.format === "dicom") return dicom(assets, read);
  if (!first || assets.length !== 1) throw new VolumeLoadError("format");
  return local(first, read, volume);
}

/** The parts of Cornerstone's streaming volume that a retry of its failed slices uses. */
interface StreamingVolume {
  readonly imageIds: readonly string[];
  readonly cachedFrames: readonly unknown[];
  framesProcessed: number;
  readonly loadStatus: { loaded: boolean; loading: boolean; callbacks: (() => void)[] };
  callLoadImage(imageId: string, index: number, options: unknown): Promise<unknown> | undefined;
  getLoaderImageOptions(imageId: string): unknown;
}

/**
 * Requests the slices of a loaded streaming volume that are not in (failed), as Cornerstone's
 * own load does, and settles once they have been tried (`Volume.refetch`). The slices in stay.
 */
export function refetchMissing(volumeId: string): Promise<void> | undefined {
  const volume = cache.getVolume(volumeId) as unknown as StreamingVolume | undefined;
  if (!volume?.loadStatus?.loaded || volume.loadStatus.loading) return undefined;
  const missing = volume.imageIds.flatMap((imageId, index) =>
    volume.cachedFrames[index] === Enums.ImageQualityStatus.FULL_RESOLUTION
      ? []
      : [{ imageId, index }],
  );
  if (missing.length === 0) return undefined;
  // Cornerstone counts a failed slice as processed: counted again, the load completes again
  // (and calls its callbacks) once each has loaded or failed once more.
  volume.framesProcessed -= missing.length;
  volume.loadStatus.loaded = false;
  volume.loadStatus.loading = true;
  const done = new Promise<void>((resolve) => volume.loadStatus.callbacks.push(resolve));
  for (const { imageId, index } of missing) {
    imageLoadPoolManager.addRequest(
      async () => {
        await volume.callLoadImage(imageId, index, volume.getLoaderImageOptions(imageId));
      },
      Enums.RequestType.Prefetch,
      { volumeId },
      0,
    );
  }
  return done;
}

async function dicom(assets: readonly ViewerAsset[], read: ViewerData["read"]): Promise<Volume> {
  const layout = dicomVolume(assets);
  if (!layout.ok) throw new VolumeLoadError(layout.reason);
  for (const { id, meta } of assets) {
    registerSource(id, { mediaType: meta.mediaType, read: () => read(id), dicom: meta.dicom });
  }
  // A multi-frame instance's frames are slices of their own (`?frame=`).
  const { order, slices } = layout;
  const imageIds = slices.map(imageIdOf);
  const release = () => {
    for (const { id } of assets) {
      const own = imageIds.filter((_, k) => order[k] === id);
      releaseAsset(id, [...new Set([baseImageId(id), ...own])]);
    }
  };
  try {
    // The volume's pixel format, window and rescale come from these instances' data sets.
    const sampled = new Set([order[0], order[order.length >> 1], order.at(-1)]);
    await Promise.all([...sampled].map((id) => (id ? prefetchInstance(id) : undefined)));
    const volumeId = `cornerstoneStreamingImageVolume:ygg-${++volumes}`;
    const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    const loaded = new Promise<void>((resolve) => {
      (volume as unknown as { load(done: () => void): void }).load(resolve);
    });
    const series = metaData.get(Enums.MetadataModules.GENERAL_SERIES, imageIds[0] ?? "");
    const modality = series?.modality as string | undefined;
    const releaseVolume = () => {
      if (cache.getVolume(volumeId)) cache.removeVolumeLoadObject(volumeId);
      release();
    };
    return {
      volumeId,
      geometry: layout.geometry,
      modality,
      refetch: () => refetchMissing(volumeId),
      hounsfield: modality === "CT",
      span: () => {
        // The lowest and highest values of the slices in so far.
        const [lower, upper] = cache.getVolume(volumeId)?.voxelManager?.getRange?.() ?? [];
        return lower !== undefined && upper !== undefined ? upper - lower : undefined;
      },
      volumes: 1,
      loaded,
      release: releaseVolume,
      discard: releaseVolume,
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** Files of several volumes kept for switching between them, up to this size. */
export const KEPT_FILE_BYTES = 512 * 1024 * 1024;

/**
 * The latest file of several volumes (a 4D NIfTI) read, decrypted, so that switching to another
 * of its volumes reads it from memory instead of decrypting it again. One file; plaintext in
 * memory only, dropped with {@link forgetVolumeFiles} when the keys lock.
 */
let kept: { readonly id: string; readonly bytes: Uint8Array<ArrayBuffer> } | undefined;

/** Drops the kept file and every volume loaded (the keys locked). */
export function forgetVolumeFiles(): void {
  kept = undefined;
  for (const key of [...shared.keys()]) drop(key);
}

async function local(asset: ViewerAsset, read: ViewerData["read"], index: number): Promise<Volume> {
  const cached = kept?.id === asset.id ? kept.bytes : undefined;
  const bytes = cached ?? (await read(asset.id));
  const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  // The worker takes the buffer it parses: a file kept for switching goes as a copy.
  let held: Promise<number> | undefined;
  const fileVolumes = () => {
    held ??= readVolumeLayout(bytes, asset.meta.format).then(
      (layout) => layout.volumes,
      () => 1,
    );
    return held;
  };
  const keep =
    cached !== undefined || (bytes.byteLength <= KEPT_FILE_BYTES && (await fileVolumes()) > 1);
  // A volume the file does not hold (an address kept from another file, or typed): its first.
  const shown = index > 0 && index >= (await fileVolumes()) ? 0 : index;
  const reply = await parse({
    bytes: whole && !keep ? bytes.buffer : bytes.slice().buffer,
    format: asset.meta.format,
    volume: shown,
  });
  if (reply.ok && reply.volume.volumes > 1 && keep) kept = { id: asset.id, bytes };
  if (!reply.ok) {
    console.error(reply.message);
    throw new VolumeLoadError(reply.code as VolumeErrorCode);
  }
  const { geometry, scalars } = reply.volume;
  const { dimensions, spacing, origin, direction } = geometry;
  const bits = scalars.BYTES_PER_ELEMENT * 8;
  // No colon: slices are named `${volumeId}_slice_${k}`, and Cornerstone reads a colon in an
  // image ID as a loader scheme (docs/spikes/cs3d-loaders.md).
  const volumeId = `ygg-volume-${++volumes}`;
  const volume = volumeLoader.createLocalVolume(volumeId, {
    dimensions,
    spacing,
    origin,
    direction: direction.flat() as Types.Mat3,
    scalarData: scalars,
    metadata: {
      BitsAllocated: bits,
      BitsStored: bits,
      HighBit: bits - 1,
      SamplesPerPixel: 1,
      PhotometricInterpretation: "MONOCHROME2",
      PixelRepresentation: scalars instanceof Uint8Array || scalars instanceof Uint16Array ? 0 : 1,
      Modality: "OT",
      ImageOrientationPatient: direction.flat().slice(0, 6),
      PixelSpacing: [spacing[1], spacing[0]],
      FrameOfReferenceUID: `2.25.${BigInt(`0x${asset.id.replaceAll("-", "")}`)}`,
      Columns: dimensions[0],
      Rows: dimensions[1],
      voiLut: [],
      VOILUTFunction: "LINEAR",
    } as unknown as Types.Metadata,
  });
  // A local volume's texture is uploaded only for frames marked as changed.
  (volume as unknown as { invalidate(): void }).invalidate();
  // The opening window: a CT's whole range (its presets follow), else the 1st to 99th percentile,
  // which a few outlying voxels do not wash out.
  const [lower, upper] = reply.hounsfield ? reply.range : reply.window;
  const releaseVolume = () => {
    if (cache.getVolume(volumeId)) cache.removeVolumeLoadObject(volumeId);
    for (const imageId of volume.imageIds) uncacheImage(imageId);
  };
  return {
    volumeId,
    geometry,
    range: { lower, upper: Math.max(upper, lower + 1) },
    hounsfield: reply.hounsfield,
    span: () => reply.range[1] - reply.range[0],
    volumes: reply.volume.volumes,
    loaded: Promise.resolve(),
    release: releaseVolume,
    discard: releaseVolume,
  };
}

/** Reads a decrypted file in a worker; the buffer is transferred there and the voxels back. */
function parse(request: VolumeRequest): Promise<VolumeReply> {
  const worker = new Worker(new URL("./volume.worker.ts", import.meta.url), {
    type: "module",
    name: "ygg volume reader",
  });
  return new Promise<VolumeReply>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<VolumeReply>) => resolve(event.data);
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage(request, [request.bytes]);
  }).finally(() => worker.terminate());
}
