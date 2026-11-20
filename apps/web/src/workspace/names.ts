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
