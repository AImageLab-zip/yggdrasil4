/**
 * The project's banner image (spec §4, §11 step 2): a project admin picks a PNG or JPEG picture,
 * which is de-identified as example images are, drawn upright, cropped to 3:1 and re-encoded as
 * a PNG of at most 1200 × 400 pixels in this page's memory, then encrypted on this device and
 * stored as the project's asset of role `banner`. Completing it makes it the project's
 * (`bannerAssetId`) and the server tombstones the one before. Never a Blob, File or object URL:
 * pixels go canvas → `ImageData` → `encodePng`.
 *
 * Without a banner, clients draw one generated from the title in the colour of the project's
 * first modality (`generatedBanner`).
 */
import type { QueryClient } from "@tanstack/react-query";
import { encodePng } from "@yggdrasil/ingest/thumbnail";
import { ApiError, api, unwrap } from "../api/client.ts";
import { drawPicture } from "../data/pictures.ts";
import { ExampleRefused, prepareExample } from "../guides/examples.ts";
import { uploadAssets } from "../upload/client.ts";
import { sealAssetSource } from "../upload/sealing.ts";
import { projectKeysQuery } from "./data.ts";

/** The banner's width and height, in pixels, at most: three times as wide as it is tall. */
export const BANNER_WIDTH = 1200;
export const BANNER_HEIGHT = 400;
/** The largest picture file taken. */
export const MAX_BANNER_BYTES = 20 * 1024 * 1024;
/** The longest side of a picture as it is drawn for cropping. */
const SOURCE_SIDE = 4096;

/** A part of a picture, in its pixels. */
export interface Crop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The largest 3:1 part of a `width` × `height` picture, at `position` (0 to 1) along the axis
 * it leaves free: from the top (0) to the bottom (1) of a picture taller than 3:1, from the left
 * to the right of a wider one.
 */
export function cropOf(width: number, height: number, position = 0.5): Crop {
  const at = Math.min(1, Math.max(0, position));
  if (width >= height * 3) {
    const cropWidth = Math.max(1, Math.round(height * 3));
    return { x: Math.round((width - cropWidth) * at), y: 0, width: cropWidth, height };
  }
  const cropHeight = Math.max(1, Math.round(width / 3));
  return { x: 0, y: Math.round((height - cropHeight) * at), width, height: cropHeight };
}

/** The size a crop is stored at: its own, scaled down (never up) to at most 1200 × 400. */
export function bannerSizeOf(crop: Crop): { width: number; height: number } {
  const scale = Math.min(1, BANNER_WIDTH / crop.width);
  const width = Math.max(3, Math.round(crop.width * scale));
  return { width, height: Math.max(1, Math.round(width / 3)) };
}

/**
 * A picked file de-identified (`prepareExample`: metadata removed; a PNG or JPEG only) and
 * drawn upright on a canvas of this page's, which the crop is taken from.
 */
export async function loadBannerSource(file: File): Promise<HTMLCanvasElement> {
  if (file.size > MAX_BANNER_BYTES) throw new ExampleRefused("too-large");
  const { bytes, meta } = await prepareExample(new Uint8Array(await file.arrayBuffer()));
  const canvas = document.createElement("canvas");
  try {
    await drawPicture(canvas, { bytes, meta }, SOURCE_SIDE);
  } catch {
    throw new ExampleRefused("format");
  }
  return canvas;
}

/** Draws `crop` of `source` on `target`, at `target`'s size. */
export function drawCrop(source: CanvasImageSource, crop: Crop, target: HTMLCanvasElement): void {
  const context = target.getContext("2d");
  if (!context) throw new Error("no-canvas");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    source,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    target.width,
    target.height,
  );
}

/** The PNG bytes of `crop` of `source`, at `bannerSizeOf(crop)`. */
export async function bannerPng(
  source: HTMLCanvasElement,
  crop: Crop,
): Promise<{ png: Uint8Array<ArrayBuffer>; width: number; height: number }> {
  const { width, height } = bannerSizeOf(crop);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  drawCrop(source, crop, canvas);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no-canvas");
  const pixels = context.getImageData(0, 0, width, height);
  const png = await encodePng({ width, height, rgba: new Uint8Array(pixels.data.buffer) });
  // Nothing of the picture stays in the canvas.
  canvas.width = 0;
  return { png, width, height };
}

/**
 * Stores `crop` of `source` as the project's banner; returns its asset ID. A key epoch that
 * changed meanwhile is fetched and the picture sealed again under a new ID.
 */
export async function storeBanner(
  queryClient: QueryClient,
  projectId: string,
  source: HTMLCanvasElement,
  crop: Crop,
): Promise<string> {
  const { png, width, height } = await bannerPng(source, crop);
  await queryClient.ensureQueryData(projectKeysQuery(projectId));
  const attempt = async () => {
    // The worker takes the buffer it seals: keep this one for a second attempt.
    const sealed = await sealAssetSource(projectId, { project: "banner" }, png.slice(), {
      kind: "asset",
      format: "banner",
      mediaType: "image/png",
      image: { width, height },
    });
    await uploadAssets(projectId, [sealed]);
    return sealed.slot.id;
  };
  let id: string;
  try {
    id = await attempt();
  } catch (error) {
    if (!(error instanceof ApiError && error.slug === "stale-epoch")) throw error;
    await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
    id = await attempt();
  }
  await queryClient.invalidateQueries({ queryKey: ["projects"] });
  return id;
}

/** Removes the project's banner: its asset is deleted, and clients draw a generated one. */
export async function removeBanner(
  queryClient: QueryClient,
  projectId: string,
  assetId: string,
): Promise<void> {
  const response = await api.DELETE("/v1/projects/{project_id}/assets/{asset_id}", {
    params: { path: { project_id: projectId, asset_id: assetId } },
  });
  if (response.response.status !== 404) unwrap(response);
  await queryClient.invalidateQueries({ queryKey: ["projects"] });
}

/** The hue of each modality plugin's generated banners. */
const MODALITY_HUES: Readonly<Record<string, number>> = {
  "ygg.volume": 212,
  "ygg.image2d": 190,
  "ygg.slide": 328,
  "ygg.ultrasound": 262,
  "ygg.video": 24,
  "ygg.signal": 142,
  "ygg.mesh": 44,
  "ygg.forms": 164,
};

/** A 32-bit FNV-1a hash of `text`. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A generated banner: two colours of a gradient and rings, all derived from its inputs. */
export interface GeneratedBanner {
  readonly from: string;
  readonly to: string;
  readonly rings: readonly { cx: number; cy: number; r: number }[];
}

/**
 * The banner drawn for a project without one: in the hue of `modality` (the plugin of its first
 * modality, `ygg.volume@1`; a hue from the title without one), with rings placed by the title,
 * on a 300 × 100 canvas. The same title and modality always give the same banner.
 */
export function generatedBanner(title: string, modality?: string): GeneratedBanner {
  const seed = hash(title);
  const known = modality === undefined ? undefined : MODALITY_HUES[modality.split("@")[0] ?? ""];
  const hue = known ?? seed % 360;
  // A small shift by title, so projects of one modality differ.
  const shifted = (hue + ((seed >>> 9) % 21) - 10 + 360) % 360;
  let state = seed || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  const rings = Array.from({ length: 4 }, () => ({
    cx: Math.round(next() * 300),
    cy: Math.round(next() * 100),
    r: Math.round(18 + next() * 60),
  }));
  return {
    from: `hsl(${shifted} 52% 30%)`,
    to: `hsl(${(shifted + 28) % 360} 58% 46%)`,
    rings,
  };
}
