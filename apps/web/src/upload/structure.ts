/**
 * The manifest's expected structure (spec §11): a study's required series, and the patient
 * completion flag that says every study holds them.
 */
import type { RequiredSeries, Structure } from "@yggdrasil/specs";

/**
 * The completion flag (spec §4: patients' plaintext completion flags) set when each of the
 * patient's studies holds every series `structure.requiredSeries` requires at its timepoint.
 * Absent otherwise: incomplete, or not checked because the manifest requires no series.
 */
export const REQUIRED_SERIES_FLAG = "required-series";

/** A study as the check sees it: its timepoint and the entry and sequence of each series. */
export interface StudyShape {
  readonly timepoint?: string;
  readonly series: readonly { readonly modality: string; readonly sequence?: string }[];
}

/** The rules that apply to a study: those without timepoints, and those naming its own. */
function rulesFor(structure: Structure | undefined, timepoint?: string): RequiredSeries[] {
  return (structure?.requiredSeries ?? []).filter(
    (rule) => !rule.timepoints || (timepoint !== undefined && rule.timepoints.includes(timepoint)),
  );
}

/** The required series a study lacks. */
export function missingSeries(
  structure: Structure | undefined,
  study: StudyShape,
): RequiredSeries[] {
  return rulesFor(structure, study.timepoint).filter(
    (rule) =>
      !study.series.some(
        (series) =>
          series.modality === rule.modality &&
          (rule.sequence === undefined || series.sequence === rule.sequence),
      ),
  );
}

/**
 * A patient's completion flags with the required-series flag recomputed from all its studies,
 * or `undefined` when the manifest requires no series (the flags are left as they are).
 */
export function completionFlags(
  structure: Structure | undefined,
  current: Readonly<Record<string, boolean>>,
  studies: readonly StudyShape[],
): Record<string, boolean> | undefined {
  if (!structure?.requiredSeries) return undefined;
  const { [REQUIRED_SERIES_FLAG]: _, ...others } = current;
  const complete =
    studies.length > 0 && studies.every((study) => missingSeries(structure, study).length === 0);
  return complete ? { ...others, [REQUIRED_SERIES_FLAG]: true } : others;
}
