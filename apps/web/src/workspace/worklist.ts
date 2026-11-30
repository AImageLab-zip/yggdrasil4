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
  | {
      /** A folder of one modality entry's series in a patient (or a study): not an item. */
      readonly kind: "group";
      readonly id: string;
      readonly modality: string;
      readonly children: WorklistNode[];
    }
  | { readonly kind: "series"; readonly id: string; readonly entry: SeriesEntry };

/** The ID of the folder of `modality`'s series in `container` (a patient or a study). */
export function groupId(container: string, modality: string): string {
  return `group:${container}:${modality}`;
}

/** Whether a tree key is a modality folder's, which no item has. */
export function isGroupKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith("group:");
}

/**
 * Series by modality entry, in `order` (the manifest's) then first seen: a folder for an entry
 * with several series, the series itself for an entry with one.
 */
function byModality(
  container: string,
  series: readonly SeriesEntry[],
  order: readonly string[],
): WorklistNode[] {
  const groups = new Map<string, SeriesEntry[]>();
  for (const entry of series) {
    const list = groups.get(entry.modality) ?? [];
    list.push(entry);
    groups.set(entry.modality, list);
  }
  const rank = (modality: string) => {
    const at = order.indexOf(modality);
    return at === -1 ? order.length : at;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([modality, list]): WorklistNode => {
      const nodes = list.map((entry): WorklistNode => ({ kind: "series", id: entry.id, entry }));
      const [only] = nodes;
      return only && nodes.length === 1
        ? only
        : { kind: "group", id: groupId(container, modality), modality, children: nodes };
    });
}

/**
 * The tree of the patients matching `query`, by pseudonym: a patient with one study lists its
 * series straight away, one with several lists its studies; either way series are in folders by
 * modality entry (`order`: the manifest's), a folder only where an entry has several. With `keep`
 * (the status filter), a row stays when it matches or a row below it does, and a matching row
 * keeps only the rows below it that match.
 */
export function worklistTree(
  index: ProjectIndex,
  query: PatientQuery,
  keep?: (id: string) => boolean,
  order: readonly string[] = [],
): WorklistNode[] {
  const tree: WorklistNode[] = index.searchPatients(query).map((patient) => {
    const studies = index.studiesOf(patient.id);
    const [single] = studies;
    return {
      kind: "patient",
      id: patient.id,
      entry: patient,
      children:
        single && studies.length === 1
          ? byModality(patient.id, index.seriesOf(single.id), order)
          : studies.map((study) => ({
              kind: "study",
              id: study.id,
              entry: study,
              children: byModality(study.id, index.seriesOf(study.id), order),
            })),
    };
  });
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

/** The IDs to expand so that `located`'s item is visible (with `index`, its modality folder). */
export function ancestorKeys(located: Located, index?: ProjectIndex): string[] {
  const keys: string[] = [];
  const { patient, study, series } = located;
  if (patient && (study || series)) keys.push(patient.id);
  if (!patient || !series) return keys;
  const several = index ? index.studiesOf(patient.id).length > 1 : true;
  if (study && several) keys.push(study.id);
  if (index && study) {
    const container = several ? study.id : patient.id;
    const siblings = index.seriesOf(study.id).filter((s) => s.modality === series.modality);
    if (siblings.length > 1) keys.push(groupId(container, series.modality));
  }
  return keys;
}
