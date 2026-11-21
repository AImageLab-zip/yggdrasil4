/**
 * What an export takes from the decrypted index (spec §14, architecture §18): patients, studies
 * and series found by the index's filters (site, modality, a clinical field, uploaded series) and
 * chosen in a tree. Choosing a row takes it with its ancestors (their metadata names the folders)
 * and the descendants the filters show; un-choosing one drops it with its descendants, and an
 * ancestor left with no chosen child.
 *
 * The choice is a set of IDs. Only rows the verified index holds count: an ID the index does not
 * hold (deleted since, or unreadable) is ignored, so the server's listings never widen it.
 */
import type { PatientEntry, ProjectIndex, SeriesEntry, StudyEntry } from "../data/projectIndex.ts";

/**
 * Whether a patient's required series are uploaded, from its plaintext completion flags (set by
 * the upload, `completionFlags`): every flag set, some, or none. They say nothing of annotations.
 */
export type PatientStatus = "done" | "started" | "todo";

export function patientStatus(completion: Readonly<Record<string, boolean>>): PatientStatus {
  const flags = Object.values(completion);
  if (flags.length > 0 && flags.every(Boolean)) return "done";
  return flags.some(Boolean) ? "started" : "todo";
}

export interface Filters {
  /** Part of a pseudonym. */
  readonly text: string;
  /** A site ID, or "" for every site. */
  readonly siteId: string;
  /** A modality of the manifest, or "" for every modality. */
  readonly modality: string;
  readonly completion: "" | PatientStatus;
  /** A field of the clinical form, and text its value must contain. */
  readonly field: string;
  readonly value: string;
}

export const NO_FILTERS: Filters = {
  text: "",
  siteId: "",
  modality: "",
  completion: "",
  field: "",
  value: "",
};

export type SelectionNode =
  | {
      readonly kind: "patient";
      readonly id: string;
      readonly entry: PatientEntry;
      readonly children: SelectionNode[];
    }
  | {
      readonly kind: "study";
      readonly id: string;
      readonly entry: StudyEntry;
      readonly children: SelectionNode[];
    }
  | { readonly kind: "series"; readonly id: string; readonly entry: SeriesEntry };

/** A clinical-form value as text, for "contains" matching. */
function valueText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function matchesPatient(patient: PatientEntry, filters: Filters): boolean {
  if (filters.siteId && patient.siteId !== filters.siteId) return false;
  const text = filters.text.trim().toLocaleLowerCase();
  if (text && !patient.meta.pseudonym.toLocaleLowerCase().includes(text)) return false;
  if (filters.completion && patientStatus(patient.completion) !== filters.completion) return false;
  if (filters.field) {
    const wanted = filters.value.trim().toLocaleLowerCase();
    const value = valueText(patient.meta.form?.[filters.field]).toLocaleLowerCase();
    if (wanted ? !value.includes(wanted) : value === "") return false;
  }
  return true;
}

/** The patients the filters show, by pseudonym, with their studies and series. */
export function selectionTree(index: ProjectIndex, filters: Filters): SelectionNode[] {
  const nodes: SelectionNode[] = [];
  for (const patient of index.searchPatients()) {
    if (!matchesPatient(patient, filters)) continue;
    const studies: SelectionNode[] = [];
    for (const study of index.studiesOf(patient.id)) {
      const series: SelectionNode[] = index
        .seriesOf(study.id)
        .filter((one) => !filters.modality || one.modality === filters.modality)
        .map((one) => ({ kind: "series", id: one.id, entry: one }));
      if (filters.modality && series.length === 0) continue;
      studies.push({ kind: "study", id: study.id, entry: study, children: series });
    }
    if (filters.modality && studies.length === 0) continue;
    nodes.push({ kind: "patient", id: patient.id, entry: patient, children: studies });
  }
  return nodes;
}

function find(nodes: readonly SelectionNode[], id: string): SelectionNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind !== "series") {
      const found = find(node.children, id);
      if (found) return found;
    }
  }
  return undefined;
}

function descendants(node: SelectionNode, into: Set<string>): void {
  into.add(node.id);
  if (node.kind !== "series") for (const child of node.children) descendants(child, into);
}

/** The IDs of a row's ancestors in the index. */
function ancestors(index: ProjectIndex, id: string): string[] {
  const series = index.series.get(id);
  const studyId = series?.studyId ?? (index.studies.has(id) ? id : undefined);
  const study = studyId ? index.studies.get(studyId) : undefined;
  const found: string[] = [];
  if (series && study) found.push(study.id);
  if (study && index.patients.has(study.patientId)) found.push(study.patientId);
  return found;
}

/** Every child of a row in the index, whatever the filters. */
function childrenOf(index: ProjectIndex, id: string): string[] {
  if (index.patients.has(id)) return index.studiesOf(id).map((s) => s.id);
  if (index.studies.has(id)) return index.seriesOf(id).map((s) => s.id);
  return [];
}

/** `chosen` with the rows of `ids` (in `tree`, the filtered tree) and what they take along. */
export function choose(
  index: ProjectIndex,
  tree: readonly SelectionNode[],
  chosen: ReadonlySet<string>,
  ids: Iterable<string>,
): Set<string> {
  const next = new Set(chosen);
  for (const id of ids) {
    const node = find(tree, id);
    if (!node) continue;
    descendants(node, next);
    for (const ancestor of ancestors(index, id)) next.add(ancestor);
  }
  return next;
}

/** `chosen` without the rows of `ids`, their descendants, and ancestors left without a child. */
export function unchoose(
  index: ProjectIndex,
  chosen: ReadonlySet<string>,
  ids: Iterable<string>,
): Set<string> {
  const next = new Set(chosen);
  const drop = (id: string) => {
    next.delete(id);
    for (const child of childrenOf(index, id)) drop(child);
  };
  for (const id of ids) {
    drop(id);
    for (const ancestor of ancestors(index, id)) {
      if (!childrenOf(index, ancestor).some((child) => next.has(child))) next.delete(ancestor);
    }
  }
  return next;
}

/** The chosen rows the verified index holds, by kind. */
export interface Resolved {
  readonly patients: readonly PatientEntry[];
  readonly studies: readonly StudyEntry[];
  readonly series: readonly SeriesEntry[];
}

export function resolve(index: ProjectIndex, chosen: ReadonlySet<string>): Resolved {
  const patients: PatientEntry[] = [];
  const studies: StudyEntry[] = [];
  const series: SeriesEntry[] = [];
  for (const id of chosen) {
    const patient = index.patients.get(id);
    if (patient) {
      patients.push(patient);
      continue;
    }
    const study = index.studies.get(id);
    if (study) {
      if (chosen.has(study.patientId)) studies.push(study);
      continue;
    }
    const one = index.series.get(id);
    if (one) {
      const parent = index.studies.get(one.studyId);
      if (parent && chosen.has(parent.id) && chosen.has(parent.patientId)) series.push(one);
    }
  }
  return { patients, studies, series };
}

export interface Counts {
  readonly patients: number;
  readonly studies: number;
  readonly series: number;
  /** Source images (assets) of the chosen series, as their rows count them. */
  readonly images: number;
  /** Ciphertext bytes of those images: about the archive's size, before annotations. */
  readonly bytes: number;
}

export function countOf(resolved: Resolved): Counts {
  let images = 0;
  let bytes = 0;
  for (const one of resolved.series) {
    images += one.assetCount;
    bytes += one.totalBytes;
  }
  return {
    patients: resolved.patients.length,
    studies: resolved.studies.length,
    series: resolved.series.length,
    images,
    bytes,
  };
}

/** Every patient, study and series the index holds: the "Everything" choice. */
export function everything(index: ProjectIndex): Set<string> {
  return new Set([...index.patients.keys(), ...index.studies.keys(), ...index.series.keys()]);
}

/** The chosen set as stored in the device draft: IDs the index still holds. */
export function keptIds(index: ProjectIndex, ids: readonly string[]): Set<string> {
  return new Set(
    ids.filter((id) => index.patients.has(id) || index.studies.has(id) || index.series.has(id)),
  );
}
