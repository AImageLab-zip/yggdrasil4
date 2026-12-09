/**
 * Computes an image's edge cost for the magnetic polygon redraw off the main thread
 * (`edgeSource.ts`): a 4000×3000 photo takes a few hundred milliseconds, which would stall a
 * stroke. The pixels arrive and the cost leaves as transferred buffers.
 */
import { type EdgeRequest, edgeCostOfRequest } from "./edgeSource.ts";

self.onmessage = ({ data }: MessageEvent<EdgeRequest>) => {
  const map = edgeCostOfRequest(data);
  self.postMessage(map, { transfer: [map.cost.buffer] });
};
