// The part of dcmjs (which ships no types) this package uses: Part 10 parsing and writing.
declare module "dcmjs" {
  /**
   * One data element. `Value` holds strings for text VRs (`DS` and `IS` as numbers), person-name
   * objects for `PN`, numbers, `ArrayBuffer`s for binary VRs and item datasets for `SQ`.
   * `_rawValue` is what was read; dcmjs writes it back while `Value` still matches it.
   */
  export interface DicomElement {
    vr: string;
    Value?: unknown[];
    _rawValue?: unknown;
  }

  /** Elements keyed by tag: eight uppercase hex digits. */
  export type DicomDataset = Record<string, DicomElement>;

  export class DicomDict {
    constructor(meta: DicomDataset);
    /** File meta information (group 0002). */
    meta: DicomDataset;
    dict: DicomDataset;
    write(options?: { allowInvalidVRLength?: boolean }): ArrayBuffer;
  }

  export const data: {
    DicomDict: typeof DicomDict;
    DicomMessage: {
      /** `untilTag` stops before that element (eight uppercase hex digits). */
      readFile(
        buffer: ArrayBuffer,
        options?: {
          ignoreErrors?: boolean;
          untilTag?: string | null;
          includeUntilTagValue?: boolean;
        },
      ): DicomDict;
    };
    DicomMetaDictionary: {
      /** Registry entries by `(GGGG,EEEE)`; `name` is the keyword, `RETIRED_`-prefixed if retired. */
      dictionary: Record<string, { name: string; vr: string } | undefined>;
    };
  };

  export const log: { setLevel(level: "trace" | "debug" | "info" | "warn" | "error"): void };
}
