/**
 * What a job ran on, as members recognise it: a target's pseudonym, study and series names from
 * the decrypted project index (architecture §5), never from the server, which holds only IDs.
 */
import type { ProjectIndex, StudyEntry } from "../data/projectIndex.ts";

export interface TargetParts {
  /** The patient's pseudonym. */
  readonly patient: string;
  /** The study's label, timepoint or date; its ordinal when it has none. */
  readonly study?: string | { readonly ordinal: number };
  /** The series' description, or its modality. */
  readonly series?: string;
}

export function studyName(entry: StudyEntry): string | { readonly ordinal: number } {
  const { meta } = entry;
  return meta.label ?? meta.timepoint ?? meta.date ?? { ordinal: entry.ordinal + 1 };
}

/**
 * The names of a job target (a patient, study or series), or null when the index does not hold
 * it (deleted since, outside the member's site, or unreadable).
 */
export function targetParts(
  index: ProjectIndex,
  target: { readonly kind: string; readonly id: string },
): TargetParts | null {
  if (target.kind === "patient") {
    const patient = index.patients.get(target.id);
    return patient ? { patient: patient.meta.pseudonym } : null;
  }
  if (target.kind === "study") {
    const study = index.studies.get(target.id);
    const patient = study && index.patients.get(study.patientId);
    return study && patient ? { patient: patient.meta.pseudonym, study: studyName(study) } : null;
  }
  const series = index.series.get(target.id);
  const study = series && index.studies.get(series.studyId);
  const patient = study && index.patients.get(study.patientId);
  if (!series || !study || !patient) return null;
  return {
    patient: patient.meta.pseudonym,
    study: studyName(study),
    series: series.meta.description ?? series.modality,
  };
}
