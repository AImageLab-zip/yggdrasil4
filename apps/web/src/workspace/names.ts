/**
 * The names the workspace gives series and studies, from what the index and the manifest hold:
 * a series by its description, else its sequence's name, else its modality's name; a study by its
 * label or timepoint, else its number. Names a member could not decrypt fall back to the IDs.
 */
import type { ManifestModality } from "@yggdrasil/specs";
import { defineMessage } from "react-intl";
import type { SeriesEntry, StudyEntry } from "../data/projectIndex.ts";

const plain = (name: unknown): string | undefined => (typeof name === "string" ? name : undefined);

/** A modality entry's display name, else its ID. */
export function modalityName(
  entries: ReadonlyMap<string, ManifestModality>,
  modality: string,
): string {
  return plain(entries.get(modality)?.name) ?? modality;
}

/** A series' name: its description, its sequence's name, or its modality's name. */
export function seriesName(
  entries: ReadonlyMap<string, ManifestModality>,
  series: Pick<SeriesEntry, "modality" | "meta">,
): string {
  const { description, sequence } = series.meta;
  if (description) return description;
  if (sequence) {
    const named = entries.get(series.modality)?.sequences?.find(({ id }) => id === sequence);
    return plain(named?.name) ?? sequence;
  }
  return modalityName(entries, series.modality);
}

/** A study's own name (label, else timepoint); none when it has neither. */
export function studyName(study: Pick<StudyEntry, "meta">): string | undefined {
  return study.meta.label ?? study.meta.timepoint;
}

/** A study with neither: its number (ordinals count from 1). */
export const studyMessage = defineMessage<{ number: number }>({
  id: "workspace.worklist.study",
  defaultMessage: "Study {number}",
});

const SEPARATORS = /[\s_\-.]+/;

/**
 * A series' name where its row already says the patient and the modality (the worklist's
 * modality folders): its description without the patient's pseudonym and the modality's words,
 * first letter capitalized, so a file name `ios_upper_DF0001` under Intraoral scan reads "Upper"
 * and `intraoral_3_DF0001` under Intraoral photographs "3". Undefined when nothing is left, or
 * when the series has no description (its name is then already short).
 */
export function shortSeriesName(
  entries: ReadonlyMap<string, ManifestModality>,
  series: Pick<SeriesEntry, "modality" | "meta">,
  pseudonym: string | undefined,
): string | undefined {
  const { description } = series.meta;
  if (!description || !fileNamed(description, pseudonym)) return undefined;
  const dropped = new Set(
    [
      ...series.modality.split(SEPARATORS),
      ...modalityName(entries, series.modality).split(SEPARATORS),
    ]
      .filter(Boolean)
      .map((word) => word.toLowerCase()),
  );
  const at = description.toLowerCase().indexOf((pseudonym ?? "").toLowerCase());
  const rest = `${description.slice(0, at)} ${description.slice(at + (pseudonym ?? "").length)}`;
  const left = rest
    .split(SEPARATORS)
    .filter((word) => word && !dropped.has(word.toLowerCase()))
    .join(" ");
  return left ? left.charAt(0).toUpperCase() + left.slice(1) : undefined;
}

/**
 * Whether a description is a file's name that carries the patient's pseudonym (a command-line
 * upload's `--name-series`, `ios_upper_DF0001`): only such a name repeats what its row says. A
 * description someone wrote ("CT chest", "AX FLAIR") stays as it is.
 */
function fileNamed(description: string, pseudonym: string | undefined): boolean {
  if (!pseudonym) return false;
  return description.toLowerCase().includes(pseudonym.toLowerCase());
}

/**
 * A series' label where its patient and modality are shown around it (the worklist's rows, the
 * patient overview's tiles): its short name, else its place among its modality's series (`place`,
 * from 1) or its modality's name when that file name says nothing else; undefined to keep
 * `seriesName`.
 */
export function placedSeriesName(
  entries: ReadonlyMap<string, ManifestModality>,
  series: Pick<SeriesEntry, "modality" | "meta">,
  pseudonym: string | undefined,
  place: number | undefined,
): string | undefined {
  const short = shortSeriesName(entries, series, pseudonym);
  if (short) return short;
  const { description } = series.meta;
  // A file name with nothing left once shortened: its place in its folder, else its modality.
  if (!description || !fileNamed(description, pseudonym)) return undefined;
  return place !== undefined ? String(place) : modalityName(entries, series.modality);
}
