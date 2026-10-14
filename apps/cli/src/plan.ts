/**
 * What an upload will write (spec §7 steps 6–7), as the command line decides it without a review
 * screen: the scanned series grouped by source patient and study, each patient with the pseudonym
 * the mapping file gives its real ID (or one assigned now, `--assign`), each new study with the
 * patient's next timepoint. Real patient IDs stay on this machine, in the mapping file.
 */
import { dicomPseudonym } from "@yggdrasil/deid";
import type { Mapping } from "@yggdrasil/upload/mapping";
import type { HostSeries } from "./ingest.ts";
import type { ProjectIndex } from "./project.ts";

export interface PlanSeries extends HostSeries {
  /** The manifest modality entry it is uploaded as: the plugin's assignment. */
  readonly modality: string;
  readonly sequence?: string;
}

export interface PlanStudy {
  /** The source study key, unique within its patient. */
  readonly key: string;
  readonly series: readonly PlanSeries[];
  readonly timepoint?: string;
}

export interface PlanPatient {
  /** `file:<source ID>`, as the web app keys patients found in files. */
  readonly key: string;
  /** The real patient ID (a DICOM Patient ID, or the folder holding other files). Never sent. */
  readonly sourceId: string;
  readonly pseudonym: string;
  readonly studies: readonly PlanStudy[];
}

export type FlaggedPolicy = "stop" | "include" | "skip";

export interface PlanOptions {
  /** Pseudonyms by real ID, from the mapping file. */
  readonly mapping: Mapping;
  /** A prefix to assign pseudonyms (`<prefix>0001`, …) to patients the mapping lacks. */
  readonly assign?: string;
  /** Series with pixel risk flags (spec §7 step 4): stop, upload them anyway, or leave them out. */
  readonly flagged: FlaggedPolicy;
  /** The manifest's timepoints, in order. */
  readonly timepoints: readonly string[];
  /** Whether the manifest takes DICOM, whose pseudonyms must then be DICOM values. */
  readonly dicom: boolean;
  /** The site the upload writes to. */
  readonly siteId: string;
}

export type PlanProblem =
  | { readonly code: "pseudonym-missing"; readonly sourceId: string }
  | { readonly code: "pseudonym-dicom"; readonly pseudonym: string }
  | { readonly code: "pseudonym-duplicate"; readonly pseudonym: string }
  | { readonly code: "pseudonym-other-site"; readonly pseudonym: string }
  | { readonly code: "flagged"; readonly series: PlanSeries };

export interface Plan {
  readonly patients: readonly PlanPatient[];
  /** Series left out: flagged with `--skip-flagged`. */
  readonly skipped: readonly PlanSeries[];
  /** Pseudonyms assigned now, by real ID; the mapping file must keep them before uploading. */
  readonly assigned: ReadonlyMap<string, string>;
  readonly problems: readonly PlanProblem[];
}

/** The next free pseudonyms `<prefix>0001`, `<prefix>0002`, … that nothing uses yet. */
function* freePseudonyms(prefix: string, used: ReadonlySet<string>): Generator<string> {
  for (let n = 1; ; n++) {
    const candidate = `${prefix}${String(n).padStart(4, "0")}`;
    if (!used.has(candidate)) yield candidate;
  }
}

export function buildPlan(
  series: readonly HostSeries[],
  index: ProjectIndex,
  options: PlanOptions,
): Plan {
  const problems: PlanProblem[] = [];
  const skipped: PlanSeries[] = [];
  const byPatient = new Map<string, Map<string, PlanSeries[]>>();
  for (const found of series) {
    const item: PlanSeries = {
      ...found,
      modality: found.scanned.modality,
      ...(found.scanned.sequence ? { sequence: found.scanned.sequence } : {}),
    };
    if (item.scanned.riskFlags.length > 0) {
      if (options.flagged === "skip") {
        skipped.push(item);
        continue;
      }
      if (options.flagged === "stop") problems.push({ code: "flagged", series: item });
    }
    const sourceId = (item.scanned.patient ?? "").trim();
    const studies = byPatient.get(sourceId) ?? new Map<string, PlanSeries[]>();
    byPatient.set(sourceId, studies);
    studies.set(item.scanned.study, [...(studies.get(item.scanned.study) ?? []), item]);
  }

  const used = new Set<string>([
    ...options.mapping.values(),
    ...[...index.patients.values()].map((patient) => patient.meta.pseudonym),
  ]);
  const free = options.assign ? freePseudonyms(options.assign, used) : undefined;
  const assigned = new Map<string, string>();
  const patients: PlanPatient[] = [];
  for (const [sourceId, studies] of byPatient) {
    let pseudonym = sourceId ? (options.mapping.get(sourceId) ?? "") : "";
    if (!pseudonym && sourceId && free) {
      pseudonym = free.next().value ?? "";
      assigned.set(sourceId, pseudonym);
    }
    if (!pseudonym) problems.push({ code: "pseudonym-missing", sourceId });
    const existing = index.byPseudonym(pseudonym);
    // New studies continue after the latest timepoint the patient's stored studies have.
    let next =
      Math.max(
        -1,
        ...(existing ? index.studiesOf(existing.id) : []).map(({ meta }) =>
          options.timepoints.indexOf(meta.timepoint ?? ""),
        ),
      ) + 1;
    patients.push({
      key: `file:${sourceId}`,
      sourceId,
      pseudonym,
      studies: [...studies].map(([key, items]): PlanStudy => {
        const timepoint = options.timepoints[next++];
        return { key, series: items, ...(timepoint ? { timepoint } : {}) };
      }),
    });
  }

  const counts = new Map<string, number>();
  for (const { pseudonym } of patients) {
    if (pseudonym) counts.set(pseudonym, (counts.get(pseudonym) ?? 0) + 1);
  }
  for (const patient of patients) {
    const { pseudonym } = patient;
    if (!pseudonym) continue;
    const hasDicom = patient.studies.some((study) =>
      study.series.some(({ scanned }) => scanned.format === "dicom"),
    );
    if ((options.dicom || hasDicom) && !dicomPseudonym(pseudonym)) {
      problems.push({ code: "pseudonym-dicom", pseudonym });
    } else if ((counts.get(pseudonym) ?? 0) > 1) {
      problems.push({ code: "pseudonym-duplicate", pseudonym });
    } else {
      const existing = index.byPseudonym(pseudonym);
      if (existing && existing.siteId !== options.siteId) {
        problems.push({ code: "pseudonym-other-site", pseudonym });
      }
    }
  }
  return { patients, skipped, assigned, problems };
}

/** The mapping file after this upload: `previous` plus the pseudonyms assigned now. */
export function mergeMapping(previous: Mapping, assigned: ReadonlyMap<string, string>): Mapping {
  return new Map([...previous, ...assigned]);
}
