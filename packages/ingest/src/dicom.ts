/**
 * DICOM for the ingest pipeline: what a file's header says before de-identification (grouping,
 * order, risk flags), and the metadata of de-identified instances (`specs/data/entity-meta-v1`).
 */
import { dicomRiskFlags, dicomStrings } from "@yggdrasil/deid";
import type { DicomAssetStructure, SeriesMeta, StudyMeta } from "@yggdrasil/specs";

/** A dcmjs data set: elements by tag, as `@yggdrasil/deid` reads and writes them. */
type Dataset = Record<string, { vr: string; Value?: unknown[] }>;

/** The first text value of an element, trimmed; undefined when empty. */
export function text(dict: Dataset, tag: string): string | undefined {
  const value = dicomStrings(dict[tag])[0]?.trim();
  return value ? value : undefined;
}

/** The numeric values of an element (dcmjs reads DS, IS and binary numbers as numbers). */
function numbers(dict: Dataset, tag: string): number[] {
  const values = dict[tag]?.Value ?? [];
  const parsed = values.map((value) => (typeof value === "string" ? Number(value) : value));
  return parsed.every((value) => typeof value === "number" && Number.isFinite(value))
    ? (parsed as number[])
    : [];
}

/** What scanning reads from one file's header. Real identifiers stay in the worker and page. */
export interface DicomFileInfo {
  readonly patient: string | null;
  readonly study: string;
  readonly series: string;
  readonly instance: string | undefined;
  readonly modality: string | undefined;
  readonly label: string;
  readonly order: number;
  readonly riskFlags: string[];
}

export function fileInfo(dict: Dataset): DicomFileInfo {
  const name = dicomStrings(dict["00100010"]).find((part) => part.trim() !== "");
  const modality = text(dict, "00080060")?.toUpperCase();
  const number = text(dict, "00200011");
  return {
    patient: text(dict, "00100020") ?? name?.trim() ?? null,
    study: text(dict, "0020000D") ?? "",
    series: text(dict, "0020000E") ?? "",
    instance: text(dict, "00080018"),
    modality,
    label: text(dict, "0008103E") ?? [modality ?? "DICOM", number].filter((part) => part).join(" "),
    order: numbers(dict, "00200013")[0] ?? Number.MAX_SAFE_INTEGER,
    riskFlags: dicomRiskFlags(dict),
  };
}

/** `YYYYMMDD` as `YYYY-MM-DD`, when it is a valid date. */
function isoDate(value: string | undefined): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value ?? "");
  if (!match) return undefined;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().startsWith(iso) ? iso : undefined;
}

/** Study fields of a de-identified instance: only what the profile kept (or shifted). */
export function studyOf(dict: Dataset): Pick<StudyMeta, "date" | "description"> {
  const date = isoDate(text(dict, "00080020"));
  const description = text(dict, "00081030");
  return { ...(date ? { date } : {}), ...(description ? { description } : {}) };
}

/** Acquisition attributes summarized in a series' metadata (`header`), by keyword. */
const HEADER: readonly (readonly [string, string])[] = [
  ["Modality", "00080060"],
  ["Manufacturer", "00080070"],
  ["ManufacturerModelName", "00081090"],
  ["BodyPartExamined", "00180015"],
  ["ScanningSequence", "00180020"],
  ["SequenceVariant", "00180021"],
  ["MRAcquisitionType", "00180023"],
  ["SliceThickness", "00180050"],
  ["KVP", "00180060"],
  ["RepetitionTime", "00180080"],
  ["EchoTime", "00180081"],
  ["InversionTime", "00180082"],
  ["MagneticFieldStrength", "00180087"],
  ["SpacingBetweenSlices", "00180088"],
  ["ConvolutionKernel", "00181210"],
  ["FlipAngle", "00181314"],
  ["SeriesNumber", "00200011"],
  ["PhotometricInterpretation", "00280004"],
  ["Rows", "00280010"],
  ["Columns", "00280011"],
  ["PixelSpacing", "00280030"],
  ["BitsStored", "00280101"],
];

/** Series fields of a de-identified instance: its description and acquisition summary. */
export function seriesOf(dict: Dataset): SeriesMeta {
  const header: NonNullable<SeriesMeta["header"]> = {};
  for (const [keyword, tag] of HEADER) {
    const element = dict[tag];
    if (!element) continue;
    const values: (string | number)[] = numbers(dict, tag);
    if (values.length === 0) {
      values.push(...dicomStrings(element).map((value) => value.trim()));
    }
    const kept = values
      .filter((value) => value !== "" && String(value).length <= 1024)
      .slice(0, 64);
    if (kept.length > 0) header[keyword] = kept.length === 1 ? (kept[0] as string | number) : kept;
  }
  const description = text(dict, "0008103E");
  return {
    kind: "series",
    ...(description ? { description } : {}),
    ...(Object.keys(header).length > 0 ? { header } : {}),
  };
}

/** Where a de-identified instance sits in its series (`DicomAssetStructure`). */
export function structureOf(dict: Dataset): DicomAssetStructure {
  const uid = text(dict, "00080018");
  const integer = (tag: string, minimum: number) => {
    const value = numbers(dict, tag)[0];
    return value !== undefined && Number.isInteger(value) && value >= minimum ? value : undefined;
  };
  const position = numbers(dict, "00200032");
  const orientation = numbers(dict, "00200037");
  const spacing = numbers(dict, "00280030");
  const structure: DicomAssetStructure = {
    sopInstanceUid: uid && /^[0-9]+(?:\.[0-9]+)*$/.test(uid) && uid.length <= 64 ? uid : undefined,
    instanceNumber: integer("00200013", Number.MIN_SAFE_INTEGER),
    frames: integer("00280008", 1),
    rows: integer("00280010", 1),
    columns: integer("00280011", 1),
    imagePositionPatient:
      position.length === 3 ? (position as [number, number, number]) : undefined,
    imageOrientationPatient:
      orientation.length === 6 && orientation.every((value) => Math.abs(value) <= 1)
        ? (orientation as [number, number, number, number, number, number])
        : undefined,
    pixelSpacing:
      spacing.length === 2 && spacing.every((value) => value > 0)
        ? (spacing as [number, number])
        : undefined,
  };
  return Object.fromEntries(
    Object.entries(structure).filter(([, value]) => value !== undefined),
  ) as DicomAssetStructure;
}
