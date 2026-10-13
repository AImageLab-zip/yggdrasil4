import type { IngestConfig } from "@yggdrasil/ingest/accept";

/**
 * What the plugin ingests (WP-89): DICOM ultrasound (Modality US: stills and multi-frame cine
 * loops) and cine loops exported as MP4 or WebM. A cine loop's movie is flagged as ultrasound
 * too: scanners burn the patient's name and the date into every frame.
 */
export const ULTRASOUND_INGEST: IngestConfig = {
  formats: ["dicom", "mp4", "webm"],
  dicomModalities: ["US"],
  fileRiskFlags: { mp4: ["ultrasound"], webm: ["ultrasound"] },
};
