/**
 * PNG and JPEG decoding from memory (`docs/architecture.md` §11). `createImageBitmap` and `<img>`
 * need a Blob or a URL for encoded bytes, which plaintext may never become (§4.7), so images go
 * through WebCodecs' `ImageDecoder`, which takes the ArrayBuffer itself. The decoded frame is
 * drawn on an OffscreenCanvas to read its pixels; canvases may hold plaintext.
 */

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** Row-major samples: one per pixel (grey) or three (RGB). */
  readonly pixels: Uint8Array<ArrayBuffer>;
  readonly samples: 1 | 3;
}

/** Thrown where the browser has no `ImageDecoder` (the viewer says so). */
export class NoImageDecoderError extends Error {
  constructor() {
    super("this browser cannot decode images from memory (no WebCodecs ImageDecoder)");
    this.name = "NoImageDecoderError";
  }
}

export async function decodeImage(
  bytes: Uint8Array<ArrayBuffer>,
  mediaType: string,
): Promise<DecodedImage> {
  if (typeof ImageDecoder === "undefined") throw new NoImageDecoderError();
  const decoder = new ImageDecoder({ data: bytes, type: mediaType, preferAnimation: false });
  try {
    const { image } = await decoder.decode({ frameIndex: 0 });
    try {
      const width = image.displayWidth;
      const height = image.displayHeight;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("no 2D context to read the decoded image");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      return pixelsFromRgba(data, width, height);
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}

/**
 * Drops alpha, and keeps one sample per pixel when every pixel is grey (radiographs exported
 * as PNG or JPEG), so window/level works on them as on monochrome DICOM.
 */
export function pixelsFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): DecodedImage {
  const count = width * height;
  let grey = true;
  for (let i = 0; i < count && grey; i++) {
    const r = rgba[4 * i];
    grey = r === rgba[4 * i + 1] && r === rgba[4 * i + 2];
  }
  if (grey) {
    const pixels = new Uint8Array(count);
    for (let i = 0; i < count; i++) pixels[i] = rgba[4 * i] ?? 0;
    return { width, height, pixels, samples: 1 };
  }
  const pixels = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    pixels[3 * i] = rgba[4 * i] ?? 0;
    pixels[3 * i + 1] = rgba[4 * i + 1] ?? 0;
    pixels[3 * i + 2] = rgba[4 * i + 2] ?? 0;
  }
  return { width, height, pixels, samples: 3 };
}
