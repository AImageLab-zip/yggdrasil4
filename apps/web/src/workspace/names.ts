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
  if (!description) return undefined;
  const dropped = new Set(
    [
      pseudonym ?? "",
      ...series.modality.split(SEPARATORS),
      ...modalityName(entries, series.modality).split(SEPARATORS),
    ]
      .filter(Boolean)
      .map((word) => word.toLowerCase()),
  );
  const left = description
    .split(SEPARATORS)
    .filter((word) => word && !dropped.has(word.toLowerCase()))
    .join(" ");
  return left ? left.charAt(0).toUpperCase() + left.slice(1) : undefined;
}

/**
 * A series' label where its patient and modality are shown around it (the worklist's rows, the
 * patient overview's tiles): its short name, else its place among its modality's series (`place`,
 * from 1), else, for a series named after a file, its modality's name; undefined to keep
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
  if (place !== undefined) return String(place);
  return series.meta.description ? modalityName(entries, series.modality) : undefined;
}
