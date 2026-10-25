/**
 * The page's side of the statistics worker: one worker per page, requests answered in order,
 * progress reported as it comes. Masks are moved to the worker, not copied.
 */
import type { Filters, StatsInput, StatsResult } from "./compute.ts";
import type { Overlap } from "./metrics.ts";
import type { StatsReply, StatsRequest } from "./protocol.ts";

type Pending = {
  resolve: (reply: Extract<StatsReply, { type: "done" }>) => void;
  reject: (error: Error) => void;
  progress?: (done: number, total: number) => void;
};

export class StatsWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private next = 1;

  constructor() {
    this.worker = new Worker(new URL("./stats.worker.ts", import.meta.url), {
      type: "module",
      name: "ygg-stats",
    });
    this.worker.addEventListener("message", ({ data }: MessageEvent<StatsReply>) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      if (data.type === "progress") {
        pending.progress?.(data.done, data.total);
        return;
      }
      this.pending.delete(data.id);
      if (data.type === "error") pending.reject(new Error(data.message));
      else pending.resolve(data);
    });
    this.worker.addEventListener("error", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("stats-worker"));
      this.pending.clear();
    });
  }

  private send(
    request: Omit<StatsRequest, "id"> & { type: StatsRequest["type"] },
    transfer: Transferable[] = [],
    progress?: Pending["progress"],
  ): Promise<Extract<StatsReply, { type: "done" }>> {
    const id = this.next;
    this.next += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, ...(progress && { progress }) });
      this.worker.postMessage({ ...request, id }, transfer);
    });
  }

  /** Hands the worker the data the next computations read. */
  async load(input: StatsInput): Promise<void> {
    await this.send({ type: "input", input } as Omit<StatsRequest, "id">);
  }

  async compute(
    filters: Filters,
    progress?: (done: number, total: number) => void,
  ): Promise<StatsResult> {
    const reply = await this.send(
      { type: "compute", filters } as Omit<StatsRequest, "id">,
      [],
      progress,
    );
    if (!reply.result) throw new Error("stats-worker");
    return reply.result;
  }

  /**
   * Each mask's voxels per label value 1…`labels`, and each pair's overlaps (`pairs` index
   * `masks`); the masks move to the worker.
   */
  async masks(
    masks: readonly (ArrayLike<number> & { buffer: ArrayBufferLike })[],
    pairs: readonly (readonly [number, number])[],
    labels: number,
  ): Promise<{ counts: number[][]; overlaps: Overlap[][] }> {
    const buffers = new Set<ArrayBuffer>();
    for (const mask of masks) if (mask.buffer instanceof ArrayBuffer) buffers.add(mask.buffer);
    const reply = await this.send(
      { type: "masks", masks, pairs, labels } as Omit<StatsRequest, "id">,
      [...buffers],
    );
    return { counts: reply.counts ?? [], overlaps: reply.overlaps ?? [] };
  }

  terminate(): void {
    this.worker.terminate();
    for (const pending of this.pending.values()) pending.reject(new Error("stats-worker"));
    this.pending.clear();
  }
}
