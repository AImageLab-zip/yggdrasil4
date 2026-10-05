/**
 * The on-upload trigger (spec §10, architecture §12: triggers run in clients). Once an upload is
 * over, the uploader's app creates a job for each new series (or its study or patient, at the
 * processor's input level) for every registered processor whose manifest entry runs on upload,
 * granting it only those inputs' keys. Creating jobs needs `jobs.run`: without it, nothing is
 * created and the page says which processors were left for someone else to run.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import type { Project } from "../projects/data.ts";
import type { UploadedSeries } from "../upload/run.ts";
import { descriptorOf, type Processor, processorsQuery, runJob } from "./api.ts";
import type { JobTarget } from "./inputs.ts";
import { initialValues, parameterForm } from "./parameters.ts";

export interface TriggerReport {
  /** Jobs created, by processor name. */
  readonly started: ReadonlyMap<string, number>;
  /** Processors whose jobs failed to be created, with the first error. */
  readonly failed: ReadonlyMap<string, unknown>;
  /** Processors that would have run, had the uploader been allowed to run jobs. */
  readonly notAllowed: readonly string[];
  /** Why the processors could not be listed, if they could not. */
  readonly error?: unknown;
}

/** The registered processors that run on upload, as the current manifest enables them. */
export function onUploadProcessors(
  processors: readonly Processor[],
  manifest: Manifest | undefined,
): Processor[] {
  const entries = new Map((manifest?.processors ?? []).map((entry) => [entry.id, entry]));
  return processors.filter(
    (p) =>
      p.status === "active" &&
      entries.get(p.processor)?.trigger === "on-upload" &&
      (p.access === "per-job" || p.holdsKey),
  );
}

/** One target per new series, study or patient the processor reads (its level and modalities). */
export function uploadTargets(
  processor: Processor,
  uploaded: readonly UploadedSeries[],
): JobTarget[] {
  const { inputs } = descriptorOf(processor);
  const fitting = uploaded.filter((series) => inputs.modalities.includes(series.plugin));
  const ids = fitting.map((series) =>
    inputs.level === "series"
      ? series.seriesId
      : inputs.level === "study"
        ? series.studyId
        : series.patientId,
  );
  return [...new Set(ids)].map((id) => ({ kind: inputs.level, id }));
}

/** Creates the on-upload jobs for `uploaded`; never throws for a job it could not create. */
export async function startUploadJobs(
  queryClient: QueryClient,
  project: Project,
  manifest: Manifest | undefined,
  uploaded: readonly UploadedSeries[],
): Promise<TriggerReport> {
  const started = new Map<string, number>();
  const failed = new Map<string, unknown>();
  const notAllowed: string[] = [];
  let processors: Processor[];
  try {
    processors = await queryClient.fetchQuery({ ...processorsQuery(project.id), staleTime: 0 });
  } catch (error) {
    return { started, failed, notAllowed, error };
  }
  const allowed = !!project.membership?.permissions.includes("jobs.run");
  for (const processor of onUploadProcessors(processors, manifest)) {
    const name = descriptorOf(processor).name;
    const targets = uploadTargets(processor, uploaded);
    if (targets.length === 0) continue;
    if (!allowed) {
      notAllowed.push(name);
      continue;
    }
    // The descriptor's defaults: nobody chooses parameters for an automatic run.
    const parameters = initialValues(parameterForm(descriptorOf(processor).parameters));
    for (const target of targets) {
      try {
        await runJob(queryClient, project.id, processor, [target], parameters);
        started.set(name, (started.get(name) ?? 0) + 1);
      } catch (error) {
        if (!failed.has(name)) failed.set(name, error);
      }
    }
  }
  return { started, failed, notAllowed };
}
