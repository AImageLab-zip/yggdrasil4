/**
 * What an upload will write (spec §7 steps 6–7): the scanned series grouped by source patient
 * and study, each patient with the pseudonym the uploader assigned and its clinical form.
 * Real patient IDs live here only on the device; rows carry pseudonyms.
 */
import type { PluginRegistry, ScannedSeries } from "@yggdrasil/plugin-api";
import type { FormField } from "@yggdrasil/specs";
import type { PatientEntry, ProjectIndex } from "../data/projectIndex.ts";
import { resolveFields } from "../fields/check.ts";
import type { Mapping } from "./mapping.ts";

/** A scanned series, with the plugin (`id@major`) whose ingest worker found it. */
export interface PlanSeries {
  /** Unique within the plan (plugins' own keys may collide). */
  readonly key: string;
  readonly plugin: string;
  readonly scanned: ScannedSeries;
}

export interface PlanStudy {
  /** The source study key, unique within its patient. */
  readonly key: string;
  readonly series: readonly PlanSeries[];
}

export interface PlanPatient {
  /** Unique within the plan: `file:<source ID>` for patients found in files, else `added:<n>`. */
  readonly key: string;
  /** The real patient ID: from the files, or typed by the uploader; may be empty. Never uploaded. */
  readonly sourceId: string;
  readonly pseudonym: string;
  /** Clinical form values by field ID (bodies of the fields' types). */
  readonly form: Readonly<Record<string, unknown>>;
  /** Whether the uploader edited the form, which then rewrites an existing patient's. */
  readonly formEdited: boolean;
  readonly studies: readonly PlanStudy[];
}

export type PlanProblemCode =
  | "empty"
  | "pseudonym-missing"
  | "pseudonym-duplicate"
  | "pseudonym-other-site"
  | "form";

export interface PlanProblem {
  readonly code: PlanProblemCode;
  /** The patient's plan key; absent for the plan as a whole. */
  readonly patient?: string;
}

export function fileKey(sourceId: string): string {
  return `file:${sourceId}`;
}

export function isAdded(patient: PlanPatient): boolean {
  return patient.key.startsWith("added:");
}

/**
 * Groups scanned series by source patient, then study. A rescan keeps what the uploader
 * entered for patients it finds again, and every patient they added by hand.
 */
export function planFromScan(
  series: readonly PlanSeries[],
  previous: readonly PlanPatient[] = [],
): PlanPatient[] {
  const byPatient = new Map<string, Map<string, PlanSeries[]>>();
  for (const item of series) {
    const sourceId = item.scanned.patient ?? "";
    const studies = byPatient.get(sourceId) ?? new Map<string, PlanSeries[]>();
    byPatient.set(sourceId, studies);
    const { study } = item.scanned;
    studies.set(study, [...(studies.get(study) ?? []), item]);
  }
  const before = new Map(previous.map((patient) => [patient.key, patient]));
  const found = [...byPatient].map(([sourceId, studies]): PlanPatient => {
    const key = fileKey(sourceId);
    const kept = before.get(key);
    return {
      key,
      sourceId: kept?.sourceId ?? sourceId,
      pseudonym: kept?.pseudonym ?? "",
      form: kept?.form ?? {},
      formEdited: kept?.formEdited ?? false,
      studies: [...studies].map(([studyKey, items]) => ({ key: studyKey, series: items })),
    };
  });
  return [...found, ...previous.filter(isAdded)];
}

/** A patient without files, for clinical forms only. */
export function addedPatient(previous: readonly PlanPatient[]): PlanPatient {
  const used = new Set(previous.map((patient) => patient.key));
  let n = 1;
  while (used.has(`added:${n}`)) n++;
  return {
    key: `added:${n}`,
    sourceId: "",
    pseudonym: "",
    form: {},
    formEdited: false,
    studies: [],
  };
}

/** Fills in pseudonyms the mapping file knows, for patients that have none yet. */
export function applyMapping(patients: readonly PlanPatient[], mapping: Mapping): PlanPatient[] {
  return patients.map((patient) => {
    const known = patient.sourceId ? mapping.get(patient.sourceId.trim()) : undefined;
    return known && patient.pseudonym.trim() === "" ? { ...patient, pseudonym: known } : patient;
  });
}

/** The mapping file after this upload: `previous` plus every patient with a real ID. */
export function mergeMapping(previous: Mapping, patients: readonly PlanPatient[]): Mapping {
  const merged = new Map(previous);
  for (const { sourceId, pseudonym } of patients) {
    if (sourceId.trim() && pseudonym.trim()) merged.set(sourceId.trim(), pseudonym.trim());
  }
  return merged;
}

/** The project's patient with this pseudonym, if the index holds one. */
export function existingPatient(index: ProjectIndex, pseudonym: string): PatientEntry | undefined {
  const wanted = pseudonym.trim();
  if (!wanted) return undefined;
  for (const patient of index.patients.values()) {
    if (patient.meta.pseudonym === wanted) return patient;
  }
  return undefined;
}

/**
 * The form a patient will have: what the uploader entered, or, for a patient the index already
 * holds and whose form they did not edit, its stored values.
 */
export function effectiveForm(
  patient: PlanPatient,
  index: ProjectIndex,
): Readonly<Record<string, unknown>> {
  if (patient.formEdited) return patient.form;
  return existingPatient(index, patient.pseudonym)?.meta.form ?? patient.form;
}

/** Why the plan cannot be uploaded yet; empty when it can. */
export function planProblems(
  patients: readonly PlanPatient[],
  index: ProjectIndex,
  siteId: string | undefined,
  form: readonly FormField[],
  registry: PluginRegistry,
): PlanProblem[] {
  if (patients.length === 0) return [{ code: "empty" }];
  const problems: PlanProblem[] = [];
  const counts = new Map<string, number>();
  for (const { pseudonym } of patients) {
    const key = pseudonym.trim();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const patient of patients) {
    const pseudonym = patient.pseudonym.trim();
    if (!pseudonym) problems.push({ code: "pseudonym-missing", patient: patient.key });
    else if ((counts.get(pseudonym) ?? 0) > 1) {
      problems.push({ code: "pseudonym-duplicate", patient: patient.key });
    } else {
      const existing = existingPatient(index, pseudonym);
      if (existing && siteId && existing.siteId !== siteId) {
        problems.push({ code: "pseudonym-other-site", patient: patient.key });
      }
    }
    const values = effectiveForm(patient, index);
    if (resolveFields(form, values, registry).some(({ problem }) => problem)) {
      problems.push({ code: "form", patient: patient.key });
    }
  }
  return problems;
}
