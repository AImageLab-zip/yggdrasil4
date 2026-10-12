// Videos (WP-87): MP4 and WebM containers read for players, and de-identified for upload.
export { av1Codec, avcCodec, hevcCodec } from "./codec.ts";
export { boxes, deidentifyMp4, type Mp4Deid, mp4Track } from "./mp4.ts";
export { type ByteSource, bufferSource } from "./source.ts";
export { MAX_SAMPLES, type VideoSample, type VideoTrack } from "./track.ts";
export { deidentifyWebm, type WebmDeid, webmTrack } from "./webm.ts";

import { mp4Track } from "./mp4.ts";
import type { ByteSource } from "./source.ts";
import type { VideoTrack } from "./track.ts";
import { webmTrack } from "./webm.ts";

/** The video track of a file of `format` (`mp4` or `webm`) read from `source`. */
export function videoTrack(format: "mp4" | "webm", source: ByteSource): Promise<VideoTrack> {
  return format === "mp4" ? mp4Track(source) : webmTrack(source);
}
