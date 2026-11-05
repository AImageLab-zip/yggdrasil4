/**
 * The FDI World Dental Federation notation (ISO 3950): a tooth is two digits, its quadrant and its
 * position from the midline. Permanent quadrants are 1 (upper right) to 4 (lower right), with
 * eight teeth each; deciduous quadrants are 5 to 8, with five. "Right" is the patient's right.
 *
 * Pure data and functions: the odontogram, the tooth markers and their tests share them.
 */

/** Which teeth a chart shows. */
export type Dentition = "permanent" | "deciduous" | "mixed";

export const DENTITIONS: readonly Dentition[] = ["permanent", "deciduous", "mixed"];

/** An FDI tooth number, as text (`"11"` … `"85"`). */
export type Tooth = string;

const quadrant = (q: number, count: number): Tooth[] =>
  Array.from({ length: count }, (_, index) => `${q}${index + 1}`);

/** The permanent teeth: 11–18, 21–28, 31–38, 41–48. */
export const PERMANENT: readonly Tooth[] = [1, 2, 3, 4].flatMap((q) => quadrant(q, 8));
/** The deciduous teeth: 51–55, 61–65, 71–75, 81–85. */
export const DECIDUOUS: readonly Tooth[] = [5, 6, 7, 8].flatMap((q) => quadrant(q, 5));
/** Every FDI tooth number. */
export const ALL_TEETH: ReadonlySet<Tooth> = new Set([...PERMANENT, ...DECIDUOUS]);

export const isTooth = (value: string): value is Tooth => ALL_TEETH.has(value);
export const isDeciduous = (tooth: Tooth): boolean => /^[5-8]/.test(tooth);

/**
 * One row of the chart as a dentist reads it, facing the patient: the patient's right on the
 * reader's left (quadrants 1 and 4, or 5 and 8, from the back teeth to the midline), then the
 * patient's left (2 and 3, or 6 and 7, from the midline outwards). This is anatomy, not text
 * direction, so it does not mirror in right-to-left languages.
 */
export interface ChartRow {
  readonly id: "upper" | "upper-deciduous" | "lower-deciduous" | "lower";
  /** The patient's right half, in reading order (back teeth first). */
  readonly right: readonly Tooth[];
  /** The patient's left half, in reading order (midline first). */
  readonly left: readonly Tooth[];
}

const back = (q: number, count: number) => quadrant(q, count).reverse();

const ROWS: Readonly<Record<ChartRow["id"], ChartRow>> = {
  upper: { id: "upper", right: back(1, 8), left: quadrant(2, 8) },
  "upper-deciduous": { id: "upper-deciduous", right: back(5, 5), left: quadrant(6, 5) },
  "lower-deciduous": { id: "lower-deciduous", right: back(8, 5), left: quadrant(7, 5) },
  lower: { id: "lower", right: back(4, 8), left: quadrant(3, 8) },
};

/** The chart's rows for `dentition`, from the top. */
export function chartRows(dentition: Dentition): ChartRow[] {
  switch (dentition) {
    case "permanent":
      return [ROWS.upper, ROWS.lower];
    case "deciduous":
      return [ROWS["upper-deciduous"], ROWS["lower-deciduous"]];
    case "mixed":
      return [ROWS.upper, ROWS["upper-deciduous"], ROWS["lower-deciduous"], ROWS.lower];
  }
}

/** The teeth a chart of `dentition` shows, in chart order (row by row, as read). */
export function teethOf(dentition: Dentition): Tooth[] {
  return chartRows(dentition).flatMap((row) => [...row.right, ...row.left]);
}

/** The position of each tooth in chart order, for sorting. */
const ORDER = new Map(teethOf("mixed").map((tooth, index) => [tooth, index]));

/** `teeth` sorted in chart order (mixed dentition's). */
export function inChartOrder(teeth: Iterable<Tooth>): Tooth[] {
  return [...teeth].sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0));
}

/** A label colour per quadrant, from the design system's label palette (`--ygg-label-*`). */
const QUADRANT_COLORS = [
  "#e5484d",
  "#0091ff",
  "#30a46c",
  "#8e4ec6",
  "#f76808",
  "#12a594",
  "#e93d82",
  "#a18072",
];

/** The colour a tooth's markers are drawn with: one per quadrant. */
export function toothColor(tooth: Tooth): string {
  return QUADRANT_COLORS[Number(tooth[0]) - 1] ?? "#5eb0ef";
}
