import type { ManifestModality, ModalityDescriptor, Target } from "@yggdrasil/specs";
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
  /** Starts the plugin's ingest worker, which serves an `IngestPipeline` (WP-21, WP-22). */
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
 * What an ingest worker does with the files of one upload (spec §5): parse, validate, de-identify
 * with the entry's profile and normalize, keeping plaintext in memory. WP-21 defines how it talks
 * to the upload orchestrator; this is the plugin-facing half.
 */
export interface IngestPipeline {
  ingest(files: readonly File[], entry: ManifestModality): AsyncIterable<IngestedSeries>;
}

export interface IngestedSeries {
  /** The format ID of the series' assets. */
  readonly format: string;
  /** The sequence ID the series was matched to, if the entry declares sequences. */
  readonly sequence?: string;
  /** One plaintext buffer per asset (`docs/architecture.md` §11 sets the granularity). */
  readonly assets: readonly ArrayBuffer[];
  /** The de-identification receipt (`specs/deid/receipt-v1`, WP-17). */
  readonly receipt: unknown;
}

/**
 * What the viewer shell hands a viewer component. Inside it, a viewer reaches the shell through
 * `@yggdrasil/viewer-shell`: `ToolbarGroup` and `SidePanel` slots, `useShortcut`, `useUndo`.
 */
export interface ViewerProps {
  readonly target: Target;
  readonly layout: string;
}
