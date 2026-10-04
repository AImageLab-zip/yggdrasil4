/**
 * The worklist's model (spec §12): the decrypted index (WP-19) as a patient → study → series tree,
 * with each node's status. Site scoping is the server's: the index holds only the rows the member
 * may read.
 */
import type {
  PatientEntry,
  PatientQuery,
  ProjectIndex,
  SeriesEntry,
  StudyEntry,
} from "../data/projectIndex.ts";

/** A patient's progress from its plaintext completion flags (one per task). */
export type PatientStatus = "done" | "started" | "todo";

export function patientStatus(completion: Readonly<Record<string, boolean>>): PatientStatus {
  const flags = Object.values(completion);
  if (flags.length > 0 && flags.every(Boolean)) return "done";
  return flags.some(Boolean) ? "started" : "todo";
}

export type WorklistNode =
  | {
      readonly kind: "patient";
      readonly id: string;
      readonly entry: PatientEntry;
      readonly children: WorklistNode[];
    }
  | {
      readonly kind: "study";
      readonly id: string;
      readonly entry: StudyEntry;
      readonly children: WorklistNode[];
    }
  | { readonly kind: "series"; readonly id: string; readonly entry: SeriesEntry };

/** The tree of the patients matching `query`, by pseudonym, with their studies and series. */
export function worklistTree(index: ProjectIndex, query: PatientQuery): WorklistNode[] {
  return index.searchPatients(query).map((patient) => ({
    kind: "patient",
    id: patient.id,
    entry: patient,
    children: index.studiesOf(patient.id).map((study) => ({
      kind: "study",
      id: study.id,
      entry: study,
      children: index.seriesOf(study.id).map((series) => ({
        kind: "series",
        id: series.id,
        entry: series,
      })),
    })),
  }));
}

/** An item of the index and its ancestors. */
export interface Located {
  readonly patient?: PatientEntry;
  readonly study?: StudyEntry;
  readonly series?: SeriesEntry;
}

/** Finds a patient, study or series by ID, with its ancestors; empty when the index lacks it. */
export function locate(index: ProjectIndex, id: string | undefined): Located {
  if (id === undefined) return {};
  const series = index.series.get(id);
  const study = index.studies.get(series?.studyId ?? id);
  const patient = index.patients.get(study?.patientId ?? id);
  if (series) return { patient, study, series };
  if (study) return { patient, study };
  return patient ? { patient } : {};
}

/** The IDs to expand so that `located`'s item is visible. */
export function ancestorKeys(located: Located): string[] {
  const keys: string[] = [];
  if (located.patient && (located.study || located.series)) keys.push(located.patient.id);
  if (located.study && located.series) keys.push(located.study.id);
  return keys;
}

/** How many of the index's patients are complete. */
export function progress(index: ProjectIndex): { readonly done: number; readonly total: number } {
  let done = 0;
  for (const patient of index.patients.values()) {
    if (patientStatus(patient.completion) === "done") done += 1;
  }
  return { done, total: index.patients.size };
}
