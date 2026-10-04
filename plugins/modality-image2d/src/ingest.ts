import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: projection radiography DICOM (CR, DX, MG, IO, PX), PNG and JPEG. */
export const IMAGE2D_INGEST: IngestConfig = {
  formats: ["dicom", "png", "jpeg"],
  dicomModalities: ["CR", "DX", "MG", "IO", "PX"],
};
