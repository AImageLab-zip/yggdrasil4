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
import { cache, Enums, metaData, type Types, volumeLoader } from "@cornerstonejs/core";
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
  /** The value range of a NIfTI or NRRD file, its initial window (DICOM has its own). */
  readonly range?: Types.VOIRange;
  /** How many volumes the file holds (a 4D NIfTI file's, volume-v1.md §7); 1 for DICOM. */
  readonly volumes: number;
  /** Settles once every slice is in (DICOM slices stream in after the views appear). */
  readonly loaded: Promise<void>;
  /** Drops the volume, its images and the decrypted instances. */
  release(): void;
}

export type VolumeErrorCode = NotAVolume | "format" | "unsupported" | "geometry";

export class VolumeLoadError extends Error {
  constructor(readonly code: VolumeErrorCode) {
    super(`not a volume: ${code}`);
    this.name = "VolumeLoadError";
  }
}

let volumes = 0;

/**
 * Loads a series' assets (one volume: the assets of one of a DICOM series' volumes, or `volume`
 * of a 4D NIfTI file, volume-v1.md §7) for display.
 */
export async function loadVolume(
  assets: ViewerData["assets"],
  read: ViewerData["read"],
  volume = 0,
): Promise<Volume> {
  const [first] = assets;
  if (first?.meta.format === "dicom") return dicom(assets, read);
  if (!first || assets.length !== 1) throw new VolumeLoadError("format");
  return local(first, read, volume);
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
    return {
      volumeId,
      geometry: layout.geometry,
      modality: series?.modality as string | undefined,
      volumes: 1,
      loaded,
      release() {
        if (cache.getVolume(volumeId)) cache.removeVolumeLoadObject(volumeId);
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** Files of several volumes kept for switching between them, up to this size (WP-106). */
export const KEPT_FILE_BYTES = 512 * 1024 * 1024;

/**
 * The latest file of several volumes (a 4D NIfTI) read, decrypted, so that switching to another
 * of its volumes reads it from memory instead of decrypting it again. One file; plaintext in
 * memory only, dropped with {@link forgetVolumeFiles} when the keys lock.
 */
let kept: { readonly id: string; readonly bytes: Uint8Array<ArrayBuffer> } | undefined;

/** Drops the kept file (the keys locked). */
export function forgetVolumeFiles(): void {
  kept = undefined;
}

async function local(asset: ViewerAsset, read: ViewerData["read"], index: number): Promise<Volume> {
  const cached = kept?.id === asset.id ? kept.bytes : undefined;
  const bytes = cached ?? (await read(asset.id));
  const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  // The worker takes the buffer it parses: a file kept for switching goes as a copy.
  const several = async () => {
    try {
      return (await readVolumeLayout(bytes, asset.meta.format)).volumes > 1;
    } catch {
      return false;
    }
  };
  const keep = cached !== undefined || (bytes.byteLength <= KEPT_FILE_BYTES && (await several()));
  const reply = await parse({
    bytes: whole && !keep ? bytes.buffer : bytes.slice().buffer,
    format: asset.meta.format,
    volume: index,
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
  const [lower, upper] = reply.range;
  return {
    volumeId,
    geometry,
    range: { lower, upper: Math.max(upper, lower + 1) },
    volumes: reply.volume.volumes,
    loaded: Promise.resolve(),
    release() {
      if (cache.getVolume(volumeId)) cache.removeVolumeLoadObject(volumeId);
      for (const imageId of volume.imageIds) uncacheImage(imageId);
    },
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
