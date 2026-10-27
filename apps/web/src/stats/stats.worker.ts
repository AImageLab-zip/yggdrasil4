/**
 * The statistics worker: figures are computed off the page's thread, so a large project
 * keeps the page responsive while it reports progress. It holds the decrypted answers it was
 * given in memory only, like the page, and sends nothing anywhere but back to the page.
 */
import { computeStats, type StatsInput } from "./compute.ts";
import { correctionStats } from "./corrections.ts";
import { humanAiStats } from "./humanAi.ts";
import { labelCounts, labelOverlaps } from "./metrics.ts";
import type { StatsReply, StatsRequest } from "./protocol.ts";

const scope = self as unknown as {
  postMessage(message: StatsReply): void;
  addEventListener(type: "message", listener: (event: MessageEvent<StatsRequest>) => void): void;
};

let input: StatsInput = {
  tasks: [],
  opinions: [],
  dataset: { patients: [], studies: [], series: [] },
  masks: [],
  maskExtents: [],
  pairs: [],
};

scope.addEventListener("message", ({ data }) => {
  try {
    if (data.type === "input") {
      input = data.input;
      scope.postMessage({ id: data.id, type: "done" });
    } else if (data.type === "compute") {
      const result = computeStats(input, data.filters, (done, total) =>
        scope.postMessage({ id: data.id, type: "progress", done, total }),
      );
      scope.postMessage({
        id: data.id,
        type: "done",
        result: {
          ...result,
          humanAi: humanAiStats(input, data.filters),
          corrections: correctionStats(input, data.filters),
        },
      });
    } else {
      const counts = data.masks.map((mask) => labelCounts(mask, data.labels));
      const overlaps = data.pairs.map(([a, b]) =>
        labelOverlaps(data.masks[a] ?? [], data.masks[b] ?? [], data.labels),
      );
      scope.postMessage({ id: data.id, type: "done", counts, overlaps });
    }
  } catch (error) {
    scope.postMessage({
      id: data.id,
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
