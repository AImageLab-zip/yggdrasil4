/**
 * Mask agreement (WP-82): the readers' masks of a labelmap task on one target, read and mapped to
 * the task's labels as a consensus maps them (WP-81), then compared label by label. Masks are
 * read only on request (each is an encrypted asset to download and decrypt); the overlaps are
 * counted in the statistics worker.
 */
import type { VolumeGeometry } from "@yggdrasil/specs";
import { Labelmap } from "@yggdrasil/viewer-shell";
import type { OpenedAnnotation } from "../annotate/api.ts";
import { readerKey } from "../annotate/consensus.ts";
import type { LabelmapIo, LabelmapTask } from "../annotate/labelmaps.ts";
import type { MaskOverlap } from "./compute.ts";
import type { Overlap } from "./metrics.ts";

type Voxels = Labelmap["voxels"];

/** The masks of one target to compare: the readers' and the recorded consensus. */
export interface MaskGroup {
  readonly target: OpenedAnnotation["row"]["target"];
  readonly opinions: readonly OpenedAnnotation[];
  readonly consensus?: OpenedAnnotation;
}

export interface CompareMasks {
  readonly io: Pick<LabelmapIo, "read" | "parse">;
  readonly entry: LabelmapTask;
  readonly groups: readonly MaskGroup[];
  /** The grid a target's masks lie on; null when it cannot be known. */
  readonly geometryOf: (group: MaskGroup) => Promise<VolumeGeometry | null>;
  /** Counts each pair's label overlaps (the statistics worker). */
  readonly overlaps: (pairs: readonly [Voxels, Voxels][], labels: number) => Promise<Overlap[][]>;
  readonly onProgress?: (done: number, total: number) => void;
  readonly signal?: AbortSignal;
}

/**
 * Reads every group's masks and compares each pair of readers, and each reader with the
 * consensus (`b` empty), label by label; a label neither drew is left out.
 */
export async function compareMasks(input: CompareMasks): Promise<MaskOverlap[]> {
  const { io, entry, groups } = input;
  const tool = entry.type.labelmap;
  const labels = entry.labels.length;
  const out: MaskOverlap[] = [];
  let done = 0;
  for (const group of groups) {
    input.signal?.throwIfAborted();
    const geometry = await input.geometryOf(group);
    const masks: { reader: string; voxels: Voxels }[] = [];
    if (geometry) {
      const sources = [
        ...group.opinions.map((opinion) => ({ reader: readerKey(opinion.row), opinion })),
        ...(group.consensus ? [{ reader: "", opinion: group.consensus }] : []),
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
    const pairs: { a: string; b: string; masks: [Voxels, Voxels] }[] = [];
    for (let i = 0; i < masks.length; i += 1) {
      for (let j = i + 1; j < masks.length; j += 1) {
        const x = masks[i] as (typeof masks)[number];
        const y = masks[j] as (typeof masks)[number];
        // The consensus always on the `b` side.
        const [a, b] = x.reader === "" ? [y, x] : [x, y];
        pairs.push({ a: a.reader, b: b.reader, masks: [a.voxels, b.voxels] });
      }
    }
    if (pairs.length > 0) {
      const counted = await input.overlaps(
        pairs.map(({ masks: m }) => m),
        labels,
      );
      pairs.forEach(({ a, b }, n) => {
        (counted[n] ?? []).forEach((overlap, label) => {
          if (overlap.a + overlap.b === 0) return;
          out.push({
            task: entry.task.id,
            target: group.target.id,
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
  return out;
}
