/**
 * Thumbnails made after the upload (spec §5). The upload makes a series' thumbnail only when it
 * can preview its pixels quickly (pictures, uncompressed DICOM), so it is never slowed down by it:
 * videos, volume files, compressed DICOM and what the command line sent arrive without one. A
 * member who may upload and shows such a series on the Data page makes it then, in the
 * background: the series' stored files are read, one picture is drawn from them
 * (`@yggdrasil/cornerstone/picture`) and sealed and uploaded as the series' `thumbnail` asset,
 * as the upload would have. One series at a time per page, each tried once per page: a series
 * whose picture cannot be made (no codec, a slide) is left alone, and nothing is retried in a
 * loop. A volume file larger than {@link MAX_FILE_BYTES} is not read for it.
 */
import type { QueryClient } from "@tanstack/react-query";
import { encodePng, thumbnailOf } from "@yggdrasil/ingest/thumbnail";
import { uploadAssets } from "../upload/client.ts";
import { sealAssetSource } from "../upload/sealing.ts";
import { assetLoader, plaintextSize, seriesAssetsQuery } from "./assets.ts";
import { seriesThumbnailQuery } from "./pictures.ts";

/** A whole file larger than this (a volume file) is not read to make a thumbnail. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;

/** The series tried in this page, by project: each once. */
const tried = new Map<string, Set<string>>();
/** The work queued: one series at a time. */
let queue: Promise<void> = Promise.resolve();

/**
 * Queues the thumbnail of series `seriesId`, which has none, unless this page tried it already.
 * Resolves once it is made (or given up), and its thumbnail query is refetched.
 */
export function makeThumbnail(
  client: QueryClient,
  projectId: string,
  seriesId: string,
): Promise<void> {
  const done = tried.get(projectId) ?? new Set<string>();
  tried.set(projectId, done);
  if (done.has(seriesId)) return Promise.resolve();
  done.add(seriesId);
  const run = queue.then(async () => {
    try {
      if (await thumbnailOfSeries(client, projectId, seriesId)) {
        await client.invalidateQueries({
          queryKey: seriesThumbnailQuery(projectId, seriesId).queryKey,
        });
      }
    } catch (error) {
      console.warn("No thumbnail for this series", error);
    }
  });
  queue = run;
  return run;
}

/** Makes and uploads the series' thumbnail; false when it has no picture to make one from. */
async function thumbnailOfSeries(
  client: QueryClient,
  projectId: string,
  seriesId: string,
): Promise<boolean> {
  // Made meanwhile (another tab, another member): nothing to do.
  const existing = await client.fetchQuery(seriesThumbnailQuery(projectId, seriesId));
  if (existing) return false;
  const { assets } = await client.fetchQuery(seriesAssetsQuery(projectId, seriesId));
  const rows = new Map(assets.map(({ row }) => [row.id, row]));
  const viewerAssets = assets.map(({ row, meta }) => ({ id: row.id, meta, ...plaintextSize(row) }));
  const whole = viewerAssets.length === 1 && !viewerAssets[0]?.meta.video;
  if (whole && (viewerAssets[0]?.size ?? 0) > MAX_FILE_BYTES) return false;
  const loader = assetLoader(projectId);
  const { seriesPicture } = await import("@yggdrasil/cornerstone/picture");
  const picture = await seriesPicture(viewerAssets, (assetId, start, end) => {
    const row = rows.get(assetId);
    if (!row) throw new Error(`asset ${assetId} is not in this series`);
    return loader.read(row, start, end) as Promise<Uint8Array<ArrayBuffer>>;
  });
  if (!picture) return false;
  const thumbnail = thumbnailOf({ ...picture, rgba: picture.rgba.buffer });
  const png = await encodePng(thumbnail);
  const source = await sealAssetSource(projectId, seriesId, png, {
    kind: "asset",
    format: "thumbnail",
    mediaType: "image/png",
    image: { width: thumbnail.width, height: thumbnail.height },
  });
  await uploadAssets(projectId, [{ ...source, slot: { ...source.slot, role: "thumbnail" } }]);
  return true;
}
