import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: tiled pyramidal TIFF slides (Aperio SVS, OME-TIFF, pyramidal TIFF). */
export const SLIDE_INGEST: IngestConfig = { formats: ["tiff"], dicomModalities: [] };
