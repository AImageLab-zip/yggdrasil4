/**
 * Small pictures read from encrypted assets: series thumbnails, the example images of label
 * guidelines and project banners. Each is a whole asset decrypted in page memory, its metadata opened against
 * the row it must belong to (the series, or the project for an example or a banner), and drawn on a canvas
 * from its bytes with the browser's `ImageDecoder`: never a Blob, File or object URL (§4.7).
 */
import { queryOptions } from "@tanstack/react-query";
import type { AssetMeta } from "@yggdrasil/specs";
import { api, unwrap } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { type AssetRow, assetLoader } from "./assets.ts";
import { writtenByOf } from "./derived.ts";
import { fetchRow, underParent } from "./verify.ts";

/** A decrypted picture: its bytes and the metadata that says how to read them. */
export interface Picture {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly meta: AssetMeta;
}

const PICTURE_TYPES = new Set(["image/png", "image/jpeg"]);

/** Opens `row`'s metadata against `parentId` and decrypts its bytes, if it is a picture. */
async function readPicture(
  projectId: string,
  row: AssetRow,
  parentId: string,
  format: string,
): Promise<Picture | null> {
  const [opened] = await keyWorker().openRows(projectId, "asset", [
    { id: row.id, parentId, encMeta: row.encMeta, writtenBy: writtenByOf(row) },
  ]);
  if (!opened || "error" in opened || opened.meta.kind !== "asset") return null;
  const meta = opened.meta;
  if (meta.format !== format || !PICTURE_TYPES.has(meta.mediaType)) return null;
  return { bytes: await assetLoader(projectId).read(row), meta };
}

/**
 * A series' thumbnail (role `thumbnail`): the newest complete one filed under it whose
 * metadata opens against the series; null when it has none.
 */
export const seriesThumbnailQuery = (projectId: string, seriesId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "series", seriesId, "thumbnail"],
    queryFn: async ({ client }): Promise<Picture | null> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const page = unwrap(
        await api.GET("/v1/projects/{project_id}/assets", {
          params: {
            path: { project_id: projectId },
            query: { seriesId, role: "thumbnail", limit: 100 },
          },
        }),
      );
      const rows = underParent("asset", page.items, seriesId)
        .filter((row) => row.state === "complete" && row.role === "thumbnail")
        // UUIDv7s sort by creation time: the newest first.
        .sort((a, b) => (a.id < b.id ? 1 : -1));
      for (const row of rows) {
        const picture = await readPicture(projectId, row, seriesId, "thumbnail");
        if (picture) return picture;
      }
      return null;
    },
    staleTime: 5 * 60_000,
  });

/**
 * An example image a manifest names (role `example`): the project's, so its metadata opens
 * against the project's ID; null when it is not one.
 */
export const exampleImageQuery = (projectId: string, assetId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "example", assetId],
    queryFn: async ({ client }): Promise<Picture | null> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const row = await fetchRow(projectId, "asset", assetId);
      if (row.role !== "example" || row.state !== "complete") return null;
      return readPicture(projectId, row, projectId, "example");
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/**
 * The project's banner image (role `banner`), as the project row names it: the project's, so its
 * metadata opens against the project's ID; null when it is not one.
 */
export const bannerQuery = (projectId: string, assetId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "banner", assetId],
    queryFn: async ({ client }): Promise<Picture | null> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const row = await fetchRow(projectId, "asset", assetId);
      if (row.role !== "banner" || row.state !== "complete") return null;
      return readPicture(projectId, row, projectId, "banner");
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

/**
 * The canvas transform that shows stored pixels upright for an EXIF orientation (1–8), and
 * whether it swaps the width and height.
 */
function orient(
  context: CanvasRenderingContext2D,
  orientation: number,
  width: number,
  height: number,
): void {
  const transforms: Record<number, [number, number, number, number, number, number]> = {
    2: [-1, 0, 0, 1, width, 0],
    3: [-1, 0, 0, -1, width, height],
    4: [1, 0, 0, -1, 0, height],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, height, 0],
    7: [0, -1, -1, 0, height, width],
    8: [0, -1, 1, 0, 0, width],
  };
  const transform = transforms[orientation];
  if (transform) context.setTransform(...transform);
}

/**
 * Draws `picture` on `canvas`, at its own size (`maxSide` caps the longer side), upright.
 * Throws when this browser cannot decode it.
 */
export async function drawPicture(
  canvas: HTMLCanvasElement,
  picture: Picture,
  maxSide = 1024,
): Promise<void> {
  if (typeof ImageDecoder === "undefined") throw new Error("no-decoder");
  const decoder = new ImageDecoder({
    data: picture.bytes,
    type: picture.meta.mediaType,
    preferAnimation: false,
  });
  try {
    const { image } = await decoder.decode({ frameIndex: 0 });
    try {
      const orientation = picture.meta.image?.orientation ?? 1;
      const swapped = orientation >= 5;
      const scale = Math.min(1, maxSide / Math.max(image.displayWidth, image.displayHeight));
      const width = Math.max(1, Math.round(image.displayWidth * scale));
      const height = Math.max(1, Math.round(image.displayHeight * scale));
      canvas.width = swapped ? height : width;
      canvas.height = swapped ? width : height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no-canvas");
      orient(context, orientation, width, height);
      context.drawImage(image, 0, 0, width, height);
      context.setTransform(1, 0, 0, 1, 0, 0);
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}
