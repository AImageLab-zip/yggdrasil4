/** Messages between the statistics page and its worker (`stats.worker.ts`). */
import type { Filters, StatsInput, StatsResult } from "./compute.ts";
import type { Overlap } from "./metrics.ts";

export type StatsRequest =
  | { readonly id: number; readonly type: "input"; readonly input: StatsInput }
  | { readonly id: number; readonly type: "compute"; readonly filters: Filters }
  | {
      readonly id: number;
      readonly type: "masks";
      /** Masks mapped to label values 1…`labels`. */
      readonly masks: readonly ArrayLike<number>[];
      /** The pairs of `masks` (indices) to compare. */
      readonly pairs: readonly (readonly [number, number])[];
      readonly labels: number;
    };

export type StatsReply =
  | {
      readonly id: number;
      readonly type: "progress";
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly id: number;
      readonly type: "done";
      readonly result?: StatsResult;
      readonly counts?: number[][];
      readonly overlaps?: Overlap[][];
    }
  | { readonly id: number; readonly type: "error"; readonly message: string };
