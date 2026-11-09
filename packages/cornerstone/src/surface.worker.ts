/**
 * Builds the volume rendering's label surfaces off the main thread (`surfaces.ts`): a copy of a
 * mask's voxels arrives transferred, its surfaces leave transferred.
 */

import { labelSurfaces } from "./surfaces.ts";
import type { SurfaceReply, SurfaceRequest } from "./volumeRendering.ts";

self.onmessage = ({ data }: MessageEvent<SurfaceRequest>) => {
  let reply: SurfaceReply;
  try {
    const voxels = data.wide ? new Uint16Array(data.voxels) : new Uint8Array(data.voxels);
    reply = { id: data.id, surfaces: labelSurfaces(voxels, data.geometry, data.values) };
  } catch (error) {
    reply = { id: data.id, surfaces: [], error: error instanceof Error ? error.message : "failed" };
  }
  self.postMessage(reply, {
    transfer: reply.surfaces.flatMap(({ points, normals, triangles }) => [
      points.buffer,
      normals.buffer,
      triangles.buffer,
    ]),
  });
};
