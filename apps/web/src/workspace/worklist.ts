/**
 * The worklist's model (spec §12): the decrypted index as a patient → study → series tree.
 * Site scoping is the server's: the index holds only the rows the member may read.
 */
import type {
  PatientEntry,
  PatientQuery,
  ProjectIndex,
  SeriesEntry,
  StudyEntry,
} from "../data/projectIndex.ts";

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

/**
 * The tree of the patients matching `query`, by pseudonym, with their studies and series. With
 * `keep` (the status filter), a row stays when it matches or a row below it does, and a matching
 * row keeps only the rows below it that match.
 */
export function worklistTree(
  index: ProjectIndex,
  query: PatientQuery,
  keep?: (id: string) => boolean,
): WorklistNode[] {
  const tree: WorklistNode[] = index.searchPatients(query).map((patient) => ({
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
  if (!keep) return tree;
  const prune = (nodes: WorklistNode[]): WorklistNode[] =>
    nodes.flatMap((node): WorklistNode[] => {
      if (node.kind === "series") return keep(node.id) ? [node] : [];
      const children = prune(node.children);
      return children.length > 0 || keep(node.id) ? [{ ...node, children }] : [];
    });
  return prune(tree);
}

/** The worklist's items in its order (patient, its studies, their series): the IDs `keep` takes. */
export function itemsInOrder(index: ProjectIndex, keep: (id: string) => boolean): string[] {
  const order: string[] = [];
  const walk = (nodes: WorklistNode[]) => {
    for (const node of nodes) {
      if (keep(node.id)) order.push(node.id);
      if (node.kind !== "series") walk(node.children);
    }
  };
  walk(worklistTree(index, {}));
  return order;
}

/**
 * The series to show for a patient- or study-level item ("Next item"): the first series of the
 * study, or of the patient's first study with one; none when there is no series.
 */
export function firstSeriesOf(
  index: ProjectIndex,
  { patientId, studyId }: { patientId: string; studyId?: string | null | undefined },
): string | undefined {
  const studies = studyId ? [studyId] : index.studiesOf(patientId).map((study) => study.id);
  for (const study of studies) {
    const [series] = index.seriesOf(study);
    if (series) return series.id;
  }
  return undefined;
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
