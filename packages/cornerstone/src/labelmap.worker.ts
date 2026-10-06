/**
 * Reads a decrypted labelmap off the main thread (`labelmapFile.ts`, review finding L4): one
 * hostile mask fails this worker, not the workspace. The plaintext arrives and the voxels leave as
 * transferred buffers, never copied by structured clone.
 */
import {
  LabelmapFileError,
  type LabelmapReply,
  type LabelmapRequest,
  readLabelmap,
} from "./labelmapFile.ts";

self.onmessage = async ({ data }: MessageEvent<LabelmapRequest>) => {
  let reply: LabelmapReply;
  try {
    reply = { ok: true, labelmap: await readLabelmap(new Uint8Array(data.bytes), data.target) };
  } catch (error) {
    reply = {
      ok: false,
      code: error instanceof LabelmapFileError ? error.code : "format",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  self.postMessage(reply, { transfer: reply.ok ? [reply.labelmap.voxels.buffer] : [] });
};
