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
  /** Values of the attributes a series may be split by ({@link SPLIT_ATTRIBUTES}), by keyword. */
  readonly attributes: Readonly<Record<string, string>>;
}

/**
 * Attributes that tell apart images a scanner put into one series (echoes, acquisitions, phases,
 * b-values, orientations, image types), and the series' own number and description, which
 * differ after the uploader merged two series (WP-70). None names the patient.
 */
export const SPLIT_ATTRIBUTES: readonly (readonly [string, string])[] = [
  ["SeriesNumber", "00200011"],
  ["SeriesDescription", "0008103E"],
  ["ImageType", "00080008"],
  ["AcquisitionNumber", "00200012"],
  ["EchoNumbers", "00180086"],
  ["EchoTime", "00180081"],
  ["TemporalPositionIdentifier", "00200100"],
  ["TriggerTime", "00181060"],
  ["DiffusionBValue", "00189087"],
  ["ImageOrientationPatient", "00200037"],
];

/** An attribute's values as one string (`\`-joined, as DICOM writes them). */
function joined(dict: Dataset, tag: string): string | undefined {
  const element = dict[tag];
  if (!element) return undefined;
  const values: (string | number)[] = numbers(dict, tag);
  if (values.length === 0) values.push(...dicomStrings(element).map((value) => value.trim()));
  const value = values.join("\\");
  return value === "" ? undefined : value;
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
    attributes: Object.fromEntries(
      SPLIT_ATTRIBUTES.flatMap(([keyword, tag]) => {
        const value = joined(dict, tag);
        return value === undefined ? [] : [[keyword, value]];
      }),
    ),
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

/** The items of a sequence element (dcmjs reads them as data sets). */
function items(dict: Dataset | undefined, tag: string): Dataset[] {
  const element = dict?.[tag];
  return element?.vr === "SQ" ? ((element.Value ?? []) as Dataset[]) : [];
}

/** Functional group sequences (PS3.3 C.7.6.16) and the attributes this module reads in them. */
const SHARED_GROUPS = "52009229";
const PER_FRAME_GROUPS = "52009230";
const PLANE_POSITION = "00209113";
const PLANE_ORIENTATION = "00209116";
const PIXEL_MEASURES = "00289110";
const POSITION = "00200032";
const ORIENTATION = "00200037";
const SPACING = "00280030";
const THICKNESS = "00180050";
const PATIENT_ORIENTATION = "00200020";

/** At most this many frame positions are recorded (`framePositions` in entity-meta-v1). */
export const MAX_FRAME_POSITIONS = 4096;

/** Valid values of the placement attributes, or undefined. */
const placement = {
  position: (values: number[]) => (values.length === 3 ? (values as Vec3) : undefined),
  orientation: (values: number[]) =>
    values.length === 6 && values.every((value) => Math.abs(value) <= 1)
      ? (values as [number, number, number, number, number, number])
      : undefined,
  spacing: (values: number[]) =>
    values.length === 2 && values.every((value) => value > 0)
      ? (values as [number, number])
      : undefined,
  thickness: (values: number[]) =>
    values.length === 1 && (values[0] ?? 0) > 0 ? values[0] : undefined,
};

type Vec3 = [number, number, number];

/** Tolerance on direction cosines (volume-v1.md §2). */
const EPS_DIR = 1e-4;
const sameNumbers = (a: readonly number[] | undefined, b: readonly number[] | undefined, eps = 0) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((value, i) => Math.abs(value - (b[i] ?? Number.NaN)) <= eps));

/**
 * Each frame's placement in an enhanced multi-frame instance (volume-v1.md §3): an attribute is
 * read from the frame's Per-frame Functional Groups item, then the Shared Functional Groups, then
 * the top-level data set, as the SDK reads them. Undefined when the instance has no functional
 * groups, or when its frames do not share one orientation and pixel spacing.
 */
function framePlacement(dict: Dataset, frames: number) {
  const shared = items(dict, SHARED_GROUPS)[0];
  const perFrame = items(dict, PER_FRAME_GROUPS);
  if (!shared && perFrame.length === 0) return undefined;
  if (perFrame.length !== frames || frames > MAX_FRAME_POSITIONS) return undefined;
  const read = (frame: Dataset | undefined, sequence: string, tag: string) => {
    for (const groups of [frame, shared]) {
      const element = items(groups, sequence)[0];
      if (element?.[tag]) return numbers(element, tag);
    }
    return numbers(dict, tag);
  };
  const placed = perFrame.map((frame) => ({
    position: placement.position(read(frame, PLANE_POSITION, POSITION)),
    orientation: placement.orientation(read(frame, PLANE_ORIENTATION, ORIENTATION)),
    spacing: placement.spacing(read(frame, PIXEL_MEASURES, SPACING)),
    thickness: placement.thickness(read(frame, PIXEL_MEASURES, THICKNESS)),
  }));
  const [first] = placed;
  if (!first?.orientation) return undefined;
  const positions: Vec3[] = [];
  for (const { position, orientation, spacing } of placed) {
    if (!position || !sameNumbers(orientation, first.orientation, EPS_DIR)) return undefined;
    if (!sameNumbers(spacing, first.spacing)) return undefined;
    positions.push(position);
  }
  return {
    imageOrientationPatient: first.orientation,
    pixelSpacing: first.spacing,
    sliceThickness: first.thickness,
    framePositions: positions as NonNullable<DicomAssetStructure["framePositions"]>,
  };
}

/**
 * The attributes that tell the volumes of a series apart (volume-v1.md §7), from the top-level
 * data set: Echo Numbers (its first value), Temporal Position Identifier, the diffusion b-value
 * and gradient orientation, and Trigger Time.
 */
function volumeKeyOf(dict: Dataset): Partial<DicomAssetStructure> {
  const integer = (tag: string) => {
    const value = numbers(dict, tag)[0];
    return value !== undefined && Number.isSafeInteger(value) ? value : undefined;
  };
  const bValue = numbers(dict, "00189087")[0];
  const trigger = numbers(dict, "00181060")[0];
  return {
    echoNumber: integer("00180086"),
    temporalPosition: integer("00200100"),
    diffusionBValue: bValue !== undefined && bValue >= 0 ? bValue : undefined,
    diffusionDirection: unitDirection(numbers(dict, "00189089")),
    triggerTime: trigger !== undefined && trigger >= 0 ? trigger : undefined,
  };
}

const unitDirection = (values: readonly number[]): Vec3 | undefined =>
  values.length === 3 && values.every((value) => Math.abs(value) <= 1)
    ? (values as unknown as Vec3)
    : undefined;

/**
 * Vendors' private diffusion attributes (volume-v1.md §7), by private creator: the b-value, and
 * for Siemens the gradient direction (in the patient's LPS axes, as the standard attribute).
 */
const PRIVATE_DIFFUSION: readonly {
  readonly group: string;
  readonly creator: string;
  readonly bValue: { readonly element: string; readonly vr: "IS" | "FL" };
  readonly direction?: string;
}[] = [
  {
    group: "0019",
    creator: "SIEMENS MR HEADER",
    bValue: { element: "0C", vr: "IS" },
    direction: "0E",
  },
  { group: "0043", creator: "GEMS_PARM_01", bValue: { element: "39", vr: "IS" } },
  { group: "2001", creator: "PHILIPS IMAGING DD 001", bValue: { element: "03", vr: "FL" } },
];

/** A private element's numbers, also when read as UN (implicit VR): text, or binary `vr`. */
function privateNumbers(dict: Dataset, tag: string, vr: "IS" | "FL" | "FD"): number[] {
  const element = dict[tag];
  const [raw] = element?.Value ?? [];
  if (!(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw)) return numbers(dict, tag);
  const bytes =
    raw instanceof ArrayBuffer
      ? new Uint8Array(raw)
      : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (vr === "IS") {
    const values = new TextDecoder("latin1")
      .decode(bytes)
      .replace(/[\0 ]+$/, "")
      .split("\\");
    const parsed = values.map((value) => Number(value.trim()));
    return parsed.every(Number.isFinite) ? parsed : [];
  }
  const size = vr === "FL" ? 4 : 8;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, i) =>
    vr === "FL" ? view.getFloat32(i * size, true) : view.getFloat64(i * size, true),
  ).filter(Number.isFinite);
}

/**
 * The diffusion b-value (and Siemens' gradient direction) of an MR instance that has no Diffusion
 * b-value (0018,9087), from its vendor's private attributes (`PRIVATE_DIFFUSION`) in the
 * original data set: the de-identified one may have lost them. GE's b-value may carry an offset
 * of 10⁹, which is dropped.
 */
export function privateDiffusion(
  dict: Dataset,
): Pick<DicomAssetStructure, "diffusionBValue" | "diffusionDirection"> {
  for (const { group, creator, bValue, direction } of PRIVATE_DIFFUSION) {
    for (let block = 0x10; block <= 0xff; block++) {
      const hex = block.toString(16).toUpperCase().padStart(2, "0");
      if (text(dict, `${group}00${hex}`)?.toUpperCase() !== creator) continue;
      let b = privateNumbers(dict, `${group}${hex}${bValue.element}`, bValue.vr)[0];
      if (b === undefined) continue;
      if (b >= 1e9) b %= 1e9;
      if (!(b >= 0)) continue;
      const vector = direction
        ? unitDirection(privateNumbers(dict, `${group}${hex}${direction}`, "FD"))
        : undefined;
      return { diffusionBValue: b, ...(vector ? { diffusionDirection: vector } : {}) };
    }
  }
  return {};
}

/**
 * Where a de-identified instance sits in its series (`DicomAssetStructure`). An enhanced
 * multi-frame instance records each frame's position, with the orientation and pixel spacing its
 * frames share (`framePositions`, read from the functional groups).
 */
/**
 * Patient Orientation (0020,0020): the directions of the rows and of the columns, when both are
 * DICOM's patient letters (A, P, R, L, H, F; one to three each). Quadruped and other codes are
 * left out.
 */
function patientOrientation(dict: Dataset): [string, string] | undefined {
  const values = (dict[PATIENT_ORIENTATION]?.Value ?? []).map((value) =>
    typeof value === "string" ? value.trim().toUpperCase() : "",
  );
  const [rows, columns] = values;
  return values.length === 2 &&
    rows !== undefined &&
    columns !== undefined &&
    [rows, columns].every((value) => /^[APRLHF]{1,3}$/.test(value))
    ? [rows, columns]
    : undefined;
}

/** At most this many frame times are recorded (`frameTimeVector` in entity-meta-v1). */
export const MAX_FRAME_TIMES = 65536;
/** At most this many ultrasound regions are recorded (`ultrasoundRegions`). */
export const MAX_REGIONS = 64;

/**
 * A multi-frame instance's frame timing (a cine loop, WP-89): Frame Time, else 1000 / Cine Rate,
 * else 1000 / Recommended Display Frame Rate, in milliseconds; and Frame Time Vector when it has
 * one value per frame.
 */
function cineOf(dict: Dataset, frames: number): Partial<DicomAssetStructure> {
  if (frames <= 1) return {};
  const positive = (tag: string) => {
    const value = numbers(dict, tag)[0];
    return value !== undefined && value > 0 ? value : undefined;
  };
  const rate = positive("00180040") ?? positive("00082144");
  const frameTime = positive("00181063") ?? (rate === undefined ? undefined : 1000 / rate);
  const vector = numbers(dict, "00181065");
  const frameTimeVector =
    vector.length === frames && frames <= MAX_FRAME_TIMES && vector.every((value) => value >= 0)
      ? (vector as [number, ...number[]])
      : undefined;
  return { frameTime, frameTimeVector };
}

/** Sequence of Ultrasound Regions (0018,6011): each item's bounds, codes and calibration. */
function ultrasoundRegions(dict: Dataset): Partial<DicomAssetStructure> {
  const regions: NonNullable<DicomAssetStructure["ultrasoundRegions"]>[number][] = [];
  for (const item of items(dict, "00186011").slice(0, MAX_REGIONS)) {
    const integer = (tag: string) => {
      const value = numbers(item, tag)[0];
      return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    };
    const real = (tag: string) => numbers(item, tag)[0];
    const [x0, y0, x1, y1] = ["00186018", "0018601A", "0018601C", "0018601E"].map(integer);
    if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) continue;
    const region = {
      x0,
      y0,
      x1,
      y1,
      spatialFormat: integer("00186012"),
      dataType: integer("00186014"),
      unitsX: integer("00186024"),
      unitsY: integer("00186026"),
      deltaX: real("0018602C"),
      deltaY: real("0018602E"),
    };
    regions.push(
      Object.fromEntries(
        Object.entries(region).filter(([, value]) => value !== undefined),
      ) as typeof region,
    );
  }
  const [first, ...rest] = regions;
  return first ? { ultrasoundRegions: [first, ...rest] } : {};
}

export function structureOf(dict: Dataset): DicomAssetStructure {
  const uid = text(dict, "00080018");
  const integer = (tag: string, minimum: number) => {
    const value = numbers(dict, tag)[0];
    return value !== undefined && Number.isInteger(value) && value >= minimum ? value : undefined;
  };
  const frames = integer("00280008", 1);
  const structure: DicomAssetStructure = {
    sopInstanceUid: uid && /^[0-9]+(?:\.[0-9]+)*$/.test(uid) && uid.length <= 64 ? uid : undefined,
    instanceNumber: integer("00200013", Number.MIN_SAFE_INTEGER),
    frames,
    rows: integer("00280010", 1),
    columns: integer("00280011", 1),
    imagePositionPatient: placement.position(numbers(dict, POSITION)),
    imageOrientationPatient: placement.orientation(numbers(dict, ORIENTATION)),
    pixelSpacing: placement.spacing(numbers(dict, SPACING)),
    sliceThickness: placement.thickness(numbers(dict, THICKNESS)),
    patientOrientation: patientOrientation(dict),
    ...framePlacement(dict, frames ?? 1),
    ...volumeKeyOf(dict),
    ...cineOf(dict, frames ?? 1),
    ...ultrasoundRegions(dict),
  };
  return Object.fromEntries(
    Object.entries(structure).filter(([, value]) => value !== undefined),
  ) as DicomAssetStructure;
}
