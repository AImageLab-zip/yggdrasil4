import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: CT, MR and PET (CBCT is CT) DICOM, NIfTI and NRRD. */
export const VOLUME_INGEST: IngestConfig = {
  formats: ["dicom", "nifti", "nrrd"],
  dicomModalities: ["CT", "MR", "PT"],
};
