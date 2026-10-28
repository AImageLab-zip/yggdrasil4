/**
 * Mask volumes and agreement: the readers' masks of a labelmap task on one target, read and
 * mapped to the task's labels as a consensus maps them, then measured and compared label by
 * label. Masks are read only on request (each is an encrypted asset to download and decrypt); the
 * voxels and overlaps are counted in the statistics worker.
 */
import type { VolumeGeometry } from "@yggdrasil/specs";
import { Labelmap } from "@yggdrasil/viewer-shell";
import type { OpenedAnnotation } from "../annotate/api.ts";
import { readerKey } from "../annotate/consensus.ts";
import type { LabelmapIo, LabelmapTask } from "../annotate/labelmaps.ts";
import { againKey, CORRECTION, type MaskExtent, type MaskOverlap, REFERENCE } from "./compute.ts";
import type { Overlap } from "./metrics.ts";

type Voxels = Labelmap["voxels"];

/**
 * The masks of one target (a video's: of one frame) to compare: the readers' (processors'
 * proposals included), the recorded consensus, the final correction (compared under the reader
 * key `CORRECTION`), the known answer (under `REFERENCE`) and the readers' second readings of
 * hidden repeat items (under `againKey` of their reader's, compared with that reader's alone).
 */
export interface MaskGroup {
  readonly target: OpenedAnnotation["row"]["target"];
  /** A video frame (from 0), for masks of video frames. */
  readonly frame?: number;
  readonly opinions: readonly OpenedAnnotation[];
  readonly consensus?: OpenedAnnotation;
  readonly correction?: OpenedAnnotation;
  readonly reference?: OpenedAnnotation;
  readonly repeats?: readonly OpenedAnnotation[];
}

export interface CompareMasks {
  readonly io: Pick<LabelmapIo, "read" | "parse">;
  readonly entry: LabelmapTask;
  readonly groups: readonly MaskGroup[];
  /** The grid a target's masks lie on; null when it cannot be known. */
  readonly geometryOf: (group: MaskGroup) => Promise<VolumeGeometry | null>;
  /** Counts each mask's labels and each pair's overlaps (the statistics worker). */
  readonly count: (
    masks: readonly Voxels[],
    pairs: readonly (readonly [number, number])[],
    labels: number,
  ) => Promise<{ counts: number[][]; overlaps: Overlap[][] }>;
  readonly onProgress?: (done: number, total: number) => void;
  readonly signal?: AbortSignal;
}

/**
 * Reads every group's masks, measures each label's volume (millimetres cubed on a series' volume,
 * pixels on an image) and compares each pair of readers, and each reader with the consensus
 * (`b` empty), the correction and the known answer, label by label; a label neither drew is left
 * out.
 */
export async function compareMasks(
  input: CompareMasks,
): Promise<{ overlaps: MaskOverlap[]; extents: MaskExtent[] }> {
  const { io, entry, groups } = input;
  const tool = entry.type.labelmap;
  const labels = entry.labels.length;
  const out: MaskOverlap[] = [];
  const extents: MaskExtent[] = [];
  let done = 0;
  for (const group of groups) {
    input.signal?.throwIfAborted();
    const geometry = await input.geometryOf(group);
    const masks: { reader: string; voxels: Voxels }[] = [];
    if (geometry) {
      const sources = [
        ...group.opinions.map((opinion) => ({ reader: readerKey(opinion.row), opinion })),
        ...(group.consensus ? [{ reader: "", opinion: group.consensus }] : []),
        ...(group.correction ? [{ reader: CORRECTION, opinion: group.correction }] : []),
        ...(group.reference ? [{ reader: REFERENCE, opinion: group.reference }] : []),
        ...(group.repeats ?? []).map((opinion) => ({
          reader: againKey(readerKey(opinion.row)),
          opinion,
        })),
      ];
      for (const { reader, opinion } of sources) {
        const body = opinion.body as never;
        try {
          const data = await io.parse(await io.read(tool.mask(body)), geometry);
          const values = new Map<number, number>();
          for (const { value, label } of tool.segments(body)) {
            const index = entry.labels.findIndex(({ id }) => id === label);
            if (index >= 0) values.set(value, index + 1);
          }
          masks.push({
            reader,
            voxels: new Labelmap(geometry, data.voxels).mapped(values, labels).voxels,
          });
        } catch {
          // A mask that cannot be read is left out of the comparison.
        }
      }
    }
    const pairs: { a: string; b: string; indices: [number, number] }[] = [];
    const seconds = new Set(
      (group.repeats ?? []).map((opinion) => againKey(readerKey(opinion.row))),
    );
    for (let i = 0; i < masks.length; i += 1) {
      for (let j = i + 1; j < masks.length; j += 1) {
        const x = masks[i] as (typeof masks)[number];
        const y = masks[j] as (typeof masks)[number];
        // A second reading is compared with its reader's first reading alone.
        const again = seconds.has(x.reader) ? x : seconds.has(y.reader) ? y : undefined;
        if (again && againKey((again === x ? y : x).reader) !== again.reader) continue;
        // The consensus always on the `b` side.
        const [a, b] = x.reader === "" ? [y, x] : [x, y];
        pairs.push({ a: a.reader, b: b.reader, indices: x.reader === "" ? [j, i] : [i, j] });
      }
    }
    if (masks.length > 0 && geometry) {
      const series = group.target.kind === "series";
      const [sx, sy, sz] = geometry.spacing;
      const voxel = series ? sx * sy * sz : 1;
      const counted = await input.count(
        masks.map(({ voxels }) => voxels),
        pairs.map(({ indices }) => indices),
        labels,
      );
      masks.forEach(({ reader }, n) => {
        // Volumes are the readings': a second reading's are in no figure.
        if (seconds.has(reader)) return;
        (counted.counts[n] ?? []).forEach((voxels, label) => {
          if (voxels === 0) return;
          extents.push({
            task: entry.task.id,
            target: group.target.id,
            ...(group.frame !== undefined && { frame: group.frame }),
            reader,
            label: entry.labels[label]?.id ?? String(label + 1),
            value: voxels * voxel,
            unit: series ? "mm3" : "px2",
          });
        });
      });
      pairs.forEach(({ a, b }, n) => {
        (counted.overlaps[n] ?? []).forEach((overlap, label) => {
          if (overlap.a + overlap.b === 0) return;
          out.push({
            task: entry.task.id,
            target: group.target.id,
            ...(group.frame !== undefined && { frame: group.frame }),
            a,
            b,
            label: entry.labels[label]?.id ?? String(label + 1),
            overlap,
          });
        });
      });
    }
    done += 1;
    input.onProgress?.(done, groups.length);
  }
  return { overlaps: out, extents };
}
