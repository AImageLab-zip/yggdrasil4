import type { IngestConfig } from "@yggdrasil/ingest/accept";

/**
 * What the plugin ingests: tiled pyramidal TIFF slides (Aperio SVS, OME-TIFF, pyramidal TIFF,
 * stacks of planes) and DICOM whole-slide images (VL Whole Slide Microscopy, Modality SM).
 */
export const SLIDE_INGEST: IngestConfig = { formats: ["tiff", "dicom"], dicomModalities: ["SM"] };
