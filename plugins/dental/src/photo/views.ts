/**
 * The five standard intraoral views of an orthodontic photo set, and how a photo's file name
 * names its view. Pure: the ingest worker, the preview samples and the tests share it.
 *
 * A file name is split into words (at punctuation, spaces, digits and camelCase humps; case is
 * ignored), and a view is recognized when the words name exactly one of:
 *
 * | View             | Words                                                             |
 * | ---------------- | ----------------------------------------------------------------- |
 * | `frontal`        | frontal, front, frontale, anterior, ant                           |
 * | `left-buccal`    | left, sx, sin, sinistra, sinistro                                 |
 * | `right-buccal`   | right, dx, des, destra, destro                                    |
 * | `upper-occlusal` | upper, max, maxilla, maxillary, sup, superior, superiore          |
 * | `lower-occlusal` | lower, mand, mandible, mandibular, inf, inferior, inferiore       |
 *
 * Words such as "buccal", "lateral" or "occlusal" may accompany them and decide nothing. A name
 * with words of two views ("upper_left") or of none is not assigned: the photo is refused.
 */

export type View = "frontal" | "left-buccal" | "right-buccal" | "upper-occlusal" | "lower-occlusal";

/** The views in the order the hanging protocol and the samples list them. */
export const VIEWS: readonly View[] = [
  "frontal",
  "left-buccal",
  "right-buccal",
  "upper-occlusal",
  "lower-occlusal",
];

/** English names, for series descriptions and samples (the viewer translates its own texts). */
export const VIEW_NAMES: Readonly<Record<View, string>> = {
  frontal: "Frontal",
  "left-buccal": "Left buccal",
  "right-buccal": "Right buccal",
  "upper-occlusal": "Upper occlusal",
  "lower-occlusal": "Lower occlusal",
};

export const VIEW_KEYWORDS: Readonly<Record<View, readonly string[]>> = {
  frontal: ["frontal", "front", "frontale", "anterior", "ant"],
  "left-buccal": ["left", "sx", "sin", "sinistra", "sinistro"],
  "right-buccal": ["right", "dx", "des", "destra", "destro"],
  "upper-occlusal": ["upper", "max", "maxilla", "maxillary", "sup", "superior", "superiore"],
  "lower-occlusal": ["lower", "mand", "mandible", "mandibular", "inf", "inferior", "inferiore"],
};

/** The words of a file name, lowercased, without its folders and extension. */
export function words(path: string): string[] {
  const name = path.split("/").pop() ?? path;
  const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return stem
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 0);
}

/** The view a file name names, or undefined when it names none or several. */
export function viewOf(path: string): View | undefined {
  const found = new Set<View>();
  for (const word of words(path)) {
    for (const view of VIEWS) if (VIEW_KEYWORDS[view].includes(word)) found.add(view);
  }
  const [view] = found;
  return found.size === 1 ? view : undefined;
}

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Whether a manifest sequence (its ID, or its plaintext name) stands for `view`: the same words
 * ("left-buccal", "Left buccal", "leftBuccal") or one of the view's keywords ("front").
 */
export function sequenceMatches(view: View, sequence: { id: string; name?: unknown }): boolean {
  const names = [sequence.id, typeof sequence.name === "string" ? sequence.name : ""]
    .map(normalize)
    .filter((name) => name.length > 0);
  const wanted = new Set([normalize(view), ...VIEW_KEYWORDS[view].map(normalize)]);
  return names.some((name) => wanted.has(name));
}
