import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: MP4 (and QuickTime) and WebM (and Matroska) videos. */
export const VIDEO_INGEST: IngestConfig = { formats: ["mp4", "webm"], dicomModalities: [] };
