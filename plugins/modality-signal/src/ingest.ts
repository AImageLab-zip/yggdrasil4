import type { IngestConfig } from "@yggdrasil/ingest/accept";

/**
 * What the plugin ingests (WP-91): DICOM waveforms (ECG, EEG, EMG, EOG, hemodynamic and
 * respiratory), EDF, EDF+ and BDF files, and PhysioNet WFDB records (a header and its signal
 * files). A series is one recording: DICOM waveform instances are a series each.
 */
export const SIGNAL_INGEST: IngestConfig = {
  formats: ["dicom", "edf", "wfdb"],
  dicomModalities: ["ECG", "EEG", "EMG", "EOG", "HD", "RESP"],
  seriesPerInstance: true,
};
