import type {
  AssetMeta,
  DeidReceipt,
  ManifestModality,
  ModalityDescriptor,
  SeriesMeta,
  StudyMeta,
  Target,
} from "@yggdrasil/specs";
import type { ComponentType } from "react";

/**
 * A modality plugin (spec §5): everything from "files dropped in the browser" to "pixels on
 * screen" for one family of data. Built-in and third-party plugins implement the same contract.
 */
export interface ModalityPlugin {
  /** Validated against `urn:ygg:schema:modality:descriptor:1` at registration. */
  readonly descriptor: ModalityDescriptor;
  /** Labels and defaults for every profile and option `descriptor.deid` lists. */
  readonly deid?: DeidCatalog;
  /** File signatures and structures the plugin recognizes (WP-22). */
  readonly accept?: readonly AcceptRule[];
  /** Starts one ingest worker serving an `IngestPipeline` (`serveIngest`); the host pools them. */
  readonly ingest?: () => Worker;
  /** Viewer components by layout ID from `descriptor.layouts` (WP-20, WP-23). */
  readonly viewers?: Readonly<Record<string, ComponentType<ViewerProps>>>;
  /** Format adapters for export. Export is Phase 2; nothing implements this yet. */
  readonly exporters?: readonly never[];
}

/** De-identification profiles and options as the wizard shows them (spec §7). English text. */
export interface DeidCatalog {
  readonly profiles: readonly DeidChoice[];
  readonly options: readonly (DeidChoice & { readonly default: boolean })[];
}

export interface DeidChoice {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/** The name, size and first bytes of a candidate file, read into memory. */
export interface FileProbe {
  readonly name: string;
  readonly size: number;
  readonly head: Uint8Array;
}

export interface AcceptRule {
  /** A format ID from the descriptor. */
  readonly format: string;
  /** How many leading bytes `matches` needs in `FileProbe.head`. */
  readonly headBytes: number;
  readonly matches: (probe: FileProbe) => boolean;
}

/**
 * What an ingest worker serves the upload orchestrator (spec §5, §7): parse and group the files
 * of one upload, then de-identify them series by series with the entry's profile, keeping
 * plaintext in memory. The worker calls `serveIngest(pipeline)`; the host may start several
 * workers of one plugin (a pool) and `open`s the same files in each, so calls name files by
 * their index in that list.
 *
 * De-identification comes after the uploader assigned each source patient a pseudonym, because
 * it writes the pseudonym and the patient's date shift (`docs/architecture.md` §3) into the data.
 * Every call must be deterministic for the same files and context: the orchestrator may
 * `prepare` an asset again after an interruption.
 */
export type IngestPipeline = {
  /** The files of this upload; later calls refer to them by index. */
  open(files: readonly File[]): void | Promise<void>;
  /** Parses and groups the opened files into series of the given manifest entries. */
  scan(entries: readonly ManifestModality[]): Promise<ScanResult>;
  /** The de-identified study and series metadata and the receipt of one scanned series. */
  describe(series: ScannedSeries, context: IngestContext): Promise<DescribedSeries>;
  /** De-identifies asset `index` of a scanned series; its buffer is transferred. */
  prepare(series: ScannedSeries, index: number, context: IngestContext): Promise<PreparedAsset>;
};

export interface ScanResult {
  readonly series: readonly ScannedSeries[];
  /** Files the plugin accepted by their first bytes but cannot ingest, with a short code. */
  readonly rejected: readonly { readonly file: number; readonly code: string }[];
}

/**
 * A series found in the files. Its patient and study keys are source identifiers (a DICOM
 * Patient ID, a Study Instance UID): they may identify the patient, so they stay on the device.
 */
export interface ScannedSeries {
  /** Unique within the upload. */
  readonly key: string;
  /** The source patient ID; null when the files name no patient. Never uploaded. */
  readonly patient: string | null;
  /** Groups the patient's series into studies. Never uploaded. */
  readonly study: string;
  /** The manifest modality entry it belongs to. */
  readonly modality: string;
  /** The entry's sequence it was matched to, if the entry declares sequences. */
  readonly sequence?: string;
  /** The format ID of its assets. */
  readonly format: string;
  /** The files of each asset, by index into the opened files (`docs/architecture.md` §11). */
  readonly assets: readonly (readonly number[])[];
  /** Plaintext bytes of the files, for progress estimates. */
  readonly bytes: number;
  /** A short label for the uploader (for example the series description). Never uploaded. */
  readonly label: string;
}

/** What de-identifying a series needs from the orchestrator. */
export interface IngestContext {
  /** The series' manifest entry: its de-identification profile and options. */
  readonly entry: ManifestModality;
  /** The project's `deid-uid` secret (UID mapping and date shifts). */
  readonly uidKey: Uint8Array;
  /** The patient's date shift in days, added to every date (negative: into the past). */
  readonly dateShiftDays: number;
  /** The pseudonym the uploader assigned to the series' patient. */
  readonly pseudonym: string;
}

export interface DescribedSeries {
  /** De-identified study fields, for the study row's metadata. */
  readonly study: Pick<StudyMeta, "date" | "description" | "label">;
  /** The series row's metadata; the orchestrator sets `sequence` from the assignment. */
  readonly meta: SeriesMeta;
  /** The de-identification receipt (`specs/deid/receipt-v1`). */
  readonly receipt: DeidReceipt;
}

export interface PreparedAsset {
  /** The de-identified plaintext of the asset. */
  readonly bytes: ArrayBuffer;
  readonly meta: AssetMeta;
}

/**
 * What the viewer shell hands a viewer component. Inside it, a viewer reaches the shell through
 * `@yggdrasil/viewer-shell`: `ToolbarGroup` and `SidePanel` slots, `useShortcut`, `useUndo`.
 */
export interface ViewerProps {
  readonly target: Target;
  readonly layout: string;
}
