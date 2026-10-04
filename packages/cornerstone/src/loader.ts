/**
 * The `ygg:` image loader (`docs/architecture.md` §11, docs/spikes/cs3d-loaders.md). Image IDs
 * are `ygg:<asset UUID>`, plus `?frame=<n>` for frames of a multi-frame DICOM instance. A viewer
 * registers where each asset's plaintext comes from (the host's decrypting reader); the loader
 * reads it into memory and hands Cornerstone ArrayBuffers, never a Blob, File or URL:
 *
 * - DICOM: the Part 10 buffer goes into Cornerstone's naturalized metadata store
 *   (`prefetchPart10Instance`), then `wadouri.loadImageFromNaturalizedMetadata` decodes the frame
 *   (in the decode worker for compressed transfer syntaxes).
 * - PNG and JPEG: decoded with `ImageDecoder` (`decode.ts`) into an image object, with this
 *   module's metadata provider describing its pixels.
 */
import { cache, Enums, imageLoader, metaData, type Types, utilities } from "@cornerstonejs/core";
import { prefetchPart10Instance, wadouri } from "@cornerstonejs/dicom-image-loader";
import { Enums as MetadataEnums, utilities as metadataUtilities } from "@cornerstonejs/metadata";
import { type DecodedImage, decodeImage } from "./decode.ts";
import type { StackImage } from "./stack.ts";

export const SCHEME = "ygg";

/** Where an asset's plaintext comes from, and how to decode it. */
export interface ImageSource {
  /** `application/dicom`, `image/png` or `image/jpeg`. */
  readonly mediaType: string;
  readonly read: () => Promise<Uint8Array<ArrayBuffer>>;
}

export const baseImageId = (assetId: string) => `${SCHEME}:${assetId}`;

export const imageIdOf = ({ assetId, frame }: StackImage) =>
  frame === undefined ? baseImageId(assetId) : `${baseImageId(assetId)}?frame=${frame}`;

/** The asset UUID of an image ID. */
const assetOf = (imageId: string) => imageId.slice(SCHEME.length + 1).replace(/\?.*$/, "");

const sources = new Map<string, ImageSource>();
/** Part 10 instances registered with the metadata store, by asset. */
const instances = new Map<string, Promise<void>>();
/** Pixel and plane metadata of decoded PNG and JPEG images, by image ID. */
const pictures = new Map<string, Record<string, unknown>>();

/** Makes `assetId` loadable; a viewer calls this before showing its images. */
export function registerSource(assetId: string, source: ImageSource): void {
  sources.set(assetId, source);
}

/**
 * Forgets an asset: its source, its Part 10 instance and decoded images in Cornerstone's caches,
 * and its metadata. Called when a viewer closes, so plaintext does not outlive it.
 */
export function releaseAsset(assetId: string, imageIds: readonly string[]): void {
  sources.delete(assetId);
  instances.delete(assetId);
  for (const imageId of imageIds) {
    if (cache.getImageLoadObject(imageId)) cache.removeImageLoadObject(imageId, { force: true });
    pictures.delete(imageId);
  }
  metadataUtilities.clearTypedCacheData(
    MetadataEnums.MetadataModules.NATURALIZED,
    baseImageId(assetId),
  );
}

/** Forgets every asset (the keys locked). */
export function releaseAll(): void {
  sources.clear();
  instances.clear();
  pictures.clear();
  metadataUtilities.clearCacheData();
}

function source(assetId: string): ImageSource {
  const found = sources.get(assetId);
  if (!found) throw new Error(`no source for asset ${assetId}`);
  return found;
}

/** Registers the instance's Part 10 buffer once (again after `releaseAsset`). */
function prefetchInstance(assetId: string): Promise<void> {
  let pending = instances.get(assetId);
  if (!pending) {
    pending = (async () => {
      const part10 = await source(assetId).read();
      // An ArrayBuffer of exactly the file: a view would be copied during naturalization.
      const buffer =
        part10.byteOffset === 0 && part10.byteLength === part10.buffer.byteLength
          ? part10.buffer
          : part10.slice().buffer;
      await prefetchPart10Instance(baseImageId(assetId), buffer);
    })();
    instances.set(assetId, pending);
    pending.catch(() => instances.delete(assetId));
  }
  return pending;
}

async function loadDicom(imageId: string, options: Record<string, unknown>) {
  await prefetchInstance(assetOf(imageId));
  return (await wadouri.loadImageFromNaturalizedMetadata(imageId, options).promise) as Types.IImage;
}

async function loadPicture(imageId: string): Promise<Types.IImage> {
  const { mediaType, read } = source(assetOf(imageId));
  const decoded = await decodeImage(await read(), mediaType);
  pictures.set(imageId, pictureModules(decoded));
  return pictureImage(imageId, decoded);
}

/**
 * Metadata of a decoded picture. No pixel spacing and no patient orientation: the image plane
 * keeps Cornerstone's defaults (1 per pixel), which it flags as `usingDefaultValues`, so viewers
 * know there are no millimetres.
 */
function pictureModules({ width, height, samples }: DecodedImage): Record<string, unknown> {
  return {
    [Enums.MetadataModules.IMAGE_PIXEL]: {
      samplesPerPixel: samples,
      photometricInterpretation: samples === 1 ? "MONOCHROME2" : "RGB",
      rows: height,
      columns: width,
      bitsAllocated: 8,
      bitsStored: 8,
      highBit: 7,
      pixelRepresentation: 0,
    },
    [Enums.MetadataModules.IMAGE_PLANE]: { rows: height, columns: width },
    [Enums.MetadataModules.GENERAL_SERIES]: { modality: "OT" },
  };
}

function pictureImage(imageId: string, { width, height, pixels, samples }: DecodedImage) {
  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    scalarData: pixels,
    width,
    height,
    numberOfComponents: samples,
  });
  const color = samples === 3;
  const { min, max } = color ? { min: 0, max: 255 } : utilities.getMinMax(pixels);
  return {
    imageId,
    dataType: "Uint8Array",
    color,
    rgba: false,
    numberOfComponents: samples,
    rows: height,
    columns: width,
    height,
    width,
    columnPixelSpacing: 1,
    rowPixelSpacing: 1,
    intercept: 0,
    slope: 1,
    invert: false,
    minPixelValue: min,
    maxPixelValue: max,
    windowCenter: color ? 128 : (min + max) / 2,
    windowWidth: color ? 256 : Math.max(max - min, 1),
    voiLUTFunction: Enums.VOILUTFunctionType.LINEAR,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    getCanvas: () => {
      throw new Error("pictures render through WebGL only");
    },
    voxelManager,
  } as unknown as Types.IImage;
}

/** Registers the scheme and the pictures' metadata provider; once per page. */
export function registerYggLoader(): void {
  imageLoader.registerImageLoader(SCHEME, (imageId, options) => {
    const { mediaType } = source(assetOf(imageId));
    const promise =
      mediaType === "application/dicom" ? loadDicom(imageId, options ?? {}) : loadPicture(imageId);
    return { promise };
  });
  metaData.addProvider(
    (type: string, imageId: string) =>
      imageId.startsWith(`${SCHEME}:`) ? pictures.get(imageId)?.[type] : undefined,
    10_000,
  );
}
