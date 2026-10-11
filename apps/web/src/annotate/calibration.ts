/**
 * Known-length calibrations of pictures (WP-83): kept in the series' metadata (`entity-meta-v1`
 * `calibrations`, one per image and frame), which members who may upload rewrite like the
 * uploader writes the series' geometry (a new `enc_meta` revision, sealed in the browser).
 */
import type { SeriesMeta } from "@yggdrasil/specs";
import { api, unwrap } from "../api/client.ts";
import type { SeriesEntry } from "../data/projectIndex.ts";
import { sealMeta } from "../upload/sealing.ts";

/** Millimetres per pixel of frame `frame` of asset `assetId`, if the series holds one. */
export function calibrationOf(
  meta: SeriesMeta | undefined,
  assetId: string,
  frame: number,
): number | undefined {
  return meta?.calibrations?.find((c) => c.asset === assetId && (c.frame ?? 0) === frame)
    ?.mmPerPixel;
}

/**
 * The series metadata with the calibration of an image set from a pixel line of `length`
 * millimetres, or removed (`length` null).
 */
export function withCalibration(
  meta: SeriesMeta,
  assetId: string,
  frame: number,
  line: readonly (readonly [number, number])[],
  length: number | null,
): SeriesMeta {
  const others = (meta.calibrations ?? []).filter(
    (c) => !(c.asset === assetId && (c.frame ?? 0) === frame),
  );
  // Pixel positions to a millionth of a pixel: what the screen gives, without float noise.
  const fine = (v: number) => Math.round(v * 1e6) / 1e6;
  const [a, b] = line.map(([x, y]) => [fine(x), fine(y)] as const);
  const pixels = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
  const next =
    length !== null && length > 0 && pixels > 0 && a && b
      ? [
          ...others,
          {
            asset: assetId,
            ...(frame > 0 && { frame }),
            mmPerPixel: length / pixels,
            line: [
              [a[0], a[1]],
              [b[0], b[1]],
            ] as [[number, number], [number, number]],
            length,
          },
        ]
      : others;
  const { calibrations: _, ...rest } = meta;
  return next.length > 0 ? { ...rest, calibrations: next } : rest;
}

/** Stores a calibration change as the series' next metadata revision. */
export async function storeCalibration(
  projectId: string,
  series: SeriesEntry,
  assetId: string,
  frame: number,
  line: readonly (readonly [number, number])[],
  length: number | null,
): Promise<void> {
  const meta = withCalibration(series.meta, assetId, frame, line, length);
  const encMeta = await sealMeta(projectId, series.id, meta, series.studyId, series.revision + 1);
  unwrap(
    await api.PATCH("/v1/projects/{project_id}/series/{series_id}", {
      params: { path: { project_id: projectId, series_id: series.id } },
      body: { encMeta },
    }),
  );
}
