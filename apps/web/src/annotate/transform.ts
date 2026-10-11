/**
 * Display transforms of pictures (WP-85): crop, mirror and rotation, kept in the series' metadata
 * (`entity-meta-v1` `transforms`, one per image and frame), which members who may upload rewrite
 * like a calibration (a new `enc_meta` revision, sealed in the browser). The stored image never
 * changes and annotations keep its pixel coordinates.
 */
import type { SeriesMeta } from "@yggdrasil/specs";
import type { PictureTransform } from "@yggdrasil/viewer-shell";
import { api, unwrap } from "../api/client.ts";
import type { SeriesEntry } from "../data/projectIndex.ts";
import { sealMeta } from "../upload/sealing.ts";

/** The display transform of frame `frame` of asset `assetId`, if the series holds one. */
export function transformOf(
  meta: SeriesMeta | undefined,
  assetId: string,
  frame: number,
): PictureTransform | undefined {
  const found = meta?.transforms?.find((t) => t.asset === assetId && (t.frame ?? 0) === frame);
  if (!found) return undefined;
  const { asset: _, frame: __, ...transform } = found;
  return transform;
}

/** The series metadata with an image's display transform set, or removed (`null`). */
export function withTransform(
  meta: SeriesMeta,
  assetId: string,
  frame: number,
  transform: PictureTransform | null,
): SeriesMeta {
  const others = (meta.transforms ?? []).filter(
    (t) => !(t.asset === assetId && (t.frame ?? 0) === frame),
  );
  const next = transform
    ? [...others, { asset: assetId, ...(frame > 0 && { frame }), ...transform }]
    : others;
  const { transforms: _, ...rest } = meta;
  return next.length > 0 ? { ...rest, transforms: next } : rest;
}

/** Stores a display transform change as the series' next metadata revision. */
export async function storeTransform(
  projectId: string,
  series: SeriesEntry,
  assetId: string,
  frame: number,
  transform: PictureTransform | null,
): Promise<void> {
  const meta = withTransform(series.meta, assetId, frame, transform);
  const encMeta = await sealMeta(projectId, series.id, meta, series.studyId, series.revision + 1);
  unwrap(
    await api.PATCH("/v1/projects/{project_id}/series/{series_id}", {
      params: { path: { project_id: projectId, series_id: series.id } },
      body: { encMeta },
    }),
  );
}
