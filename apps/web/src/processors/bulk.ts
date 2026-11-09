/**
 * Running a processor on every item of a project (the Processors page's "Run on every …"): the
 * targets of its input level that hold a series of its modalities, read from the decrypted
 * project index, split into jobs. A job's targets must share a site (the server refuses
 * `mixed-sites`), and a job carries the inputs of each of its targets in its lease, so jobs stay
 * small: one that fails is run again on its own.
 */
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import type { ProjectIndex } from "../data/projectIndex.ts";
import type { JobTarget } from "./inputs.ts";

/** Targets per job; the server takes up to 1000. */
export const BULK_JOB_TARGETS = 100;

/**
 * Every target of `descriptor`'s level in the index that holds a series of its modalities, as
 * jobs: grouped by site, then in pseudonym order, at most `size` per job.
 */
export function bulkJobs(
  index: ProjectIndex,
  descriptor: Pick<ProcessorDescriptor, "inputs">,
  size: number = BULK_JOB_TARGETS,
): JobTarget[][] {
  const { level, modalities } = descriptor.inputs;
  const bySite = new Map<string, { target: JobTarget; order: string }[]>();
  const seen = new Set<string>();
  for (const series of index.series.values()) {
    if (!modalities.includes(series.plugin)) continue;
    const study = index.studies.get(series.studyId);
    const patient = study && index.patients.get(study.patientId);
    if (!study || !patient) continue;
    const id = level === "series" ? series.id : level === "study" ? study.id : patient.id;
    if (seen.has(id)) continue;
    seen.add(id);
    const order = [
      patient.meta.pseudonym,
      String(study.ordinal).padStart(6, "0"),
      level === "series" ? series.createdAt : "",
      id,
    ].join("\u0000");
    const list = bySite.get(patient.siteId) ?? [];
    list.push({ target: { kind: level, id }, order });
    bySite.set(patient.siteId, list);
  }
  const jobs: JobTarget[][] = [];
  for (const site of [...bySite.keys()].sort()) {
    const targets = (bySite.get(site) ?? [])
      .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
      .map((entry) => entry.target);
    for (let at = 0; at < targets.length; at += size) jobs.push(targets.slice(at, at + size));
  }
  return jobs;
}
