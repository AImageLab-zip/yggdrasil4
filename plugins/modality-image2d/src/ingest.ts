import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: projection radiography DICOM (CR, DX, MG, IO, PX), PNG, JPEG and HEIC. */
export const IMAGE2D_INGEST: IngestConfig = {
  formats: ["dicom", "png", "jpeg", "heic"],
  dicomModalities: ["CR", "DX", "MG", "IO", "PX"],
};
