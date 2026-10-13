/**
 * HEIC pictures decoded from memory (WP-93), for the viewer and the upload review: no browser but
 * Safari decodes HEVC stills, so libheif (libheif-js, WebAssembly inlined in its bundle, loaded on
 * first use) decodes them to RGBA, with the image's rotation, mirror and crop applied. The bytes
 * never become a Blob or a URL (`docs/architecture.md` §4.7).
 */
/// <reference path="./libheif.d.ts" />
import type { LibHeif } from "libheif-js/libheif-wasm/libheif-bundle.mjs";
import { DeidError } from "./errors.ts";

/** The most pixels a decoded picture may hold: 2^28 (a 16384 × 16384 picture). */
export const MAX_HEIC_PIXELS = 2 ** 28;

export interface DecodedPicture {
  readonly width: number;
  readonly height: number;
  /** `width` × `height` RGBA pixels, row by row. */
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
}

let loading: Promise<LibHeif> | undefined;

function libheif(): Promise<LibHeif> {
  loading ??= import("libheif-js/libheif-wasm/libheif-bundle.mjs").then((module) =>
    module.default(),
  );
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

/** Decodes a HEIC file's primary image. Fails with `DeidError("format")` on unreadable files. */
export async function decodeHeic(bytes: Uint8Array): Promise<DecodedPicture> {
  const { HeifDecoder } = await libheif();
  let images: ReturnType<InstanceType<LibHeif["HeifDecoder"]>["decode"]>;
  try {
    images = new HeifDecoder().decode(bytes);
  } catch (error) {
    throw new DeidError("format", `Not a readable HEIC file: ${String(error)}`);
  }
  try {
    const image = images.find((candidate) => candidate.is_primary()) ?? images[0];
    if (!image) throw new DeidError("format", "The HEIC file holds no image");
    const width = image.get_width();
    const height = image.get_height();
    if (!(width > 0 && height > 0 && width * height <= MAX_HEIC_PIXELS)) {
      throw new DeidError("format", `A HEIC picture of ${width} × ${height} pixels is not shown`);
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    const shown = await new Promise<boolean>((resolve) =>
      image.display({ data: rgba, width, height }, (result) => resolve(result !== null)),
    );
    if (!shown) throw new DeidError("format", "The HEIC picture cannot be decoded");
    return { width, height, rgba };
  } finally {
    for (const image of images) image.free();
  }
}
