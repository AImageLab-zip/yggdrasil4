/**
 * The on-upload trigger (spec §10, architecture §12: triggers run in clients). Once an upload is
 * over, the uploader's app creates a job for each new series (or its study or patient, at the
 * processor's input level) for every registered processor whose manifest entry runs on upload,
 * granting it only those inputs' keys. Creating jobs needs `jobs.run`: without it, nothing is
 * created and the page says which processors were left for someone else to run.
 *
 * Nobody confirms these jobs, so their targets, triggers and parameters come only from the
 * descriptor the admin signed (`verifiedDescriptor`), never from the server's copy (review
 * finding R1-M4): a processor whose descriptor does not check is reported as failed.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { Manifest, ProcessorDescriptor } from "@yggdrasil/specs";
import { ApiError, api, unwrap } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import type { Project } from "../projects/data.ts";
import type { UploadedSeries } from "../upload/run.ts";
import { type Processor, processorsQuery, runJob, verifiedDescriptor } from "./api.ts";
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

/**
 * One target per new series, study or patient a processor of `descriptor` (the verified one)
 * reads, at its level and of its modalities.
 */
export function uploadTargets(
  descriptor: ProcessorDescriptor,
  uploaded: readonly UploadedSeries[],
): JobTarget[] {
  const { inputs } = descriptor;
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
    let descriptor: ProcessorDescriptor;
    try {
      descriptor = await verifiedDescriptor(queryClient, project.id, processor);
    } catch (error) {
      // Named by its manifest entry: its descriptor did not check (threat-model limit 11).
      failed.set(processor.processor, error);
      continue;
    }
    const name = descriptor.name;
    if (!descriptor.triggers.includes("on-upload")) continue;
    const targets = uploadTargets(descriptor, uploaded);
    if (targets.length === 0) continue;
    if (!allowed) {
      notAllowed.push(name);
      continue;
    }
    // The signed descriptor's defaults: nobody chooses parameters for an automatic run.
    const parameters = initialValues(parameterForm(descriptor.parameters));
    for (const target of targets) {
      try {
        await runJob(
          queryClient,
          project.id,
          processor,
          [target],
          parameters,
          undefined,
          "on-upload",
        );
        started.set(name, (started.get(name) ?? 0) + 1);
      } catch (error) {
        // Started already (a resumed upload): the server keeps one per target (§39).
        if (alreadyStarted(error)) continue;
        if (!failed.has(name)) failed.set(name, error);
      }
    }
  }
  return { started, failed, notAllowed };
}

/** The server's answer to a second on-upload job of a processor on a target (architecture §39). */
function alreadyStarted(error: unknown): boolean {
  return error instanceof ApiError && error.slug === "job-exists";
}

const CHAIN_DEPTH = 16;

/** Derived series whose on-upload processors were not started yet (`chain=pending`). */
export const chainPendingQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "series", "chain-pending"],
    queryFn: async () => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = unwrap(
          await api.GET("/v1/projects/{project_id}/series", {
            params: {
              path: { project_id: projectId },
              query: { chain: "pending", cursor, limit: 1000 },
            },
          }),
        );
        ids.push(...page.items.map((row) => row.id));
        cursor = page.next ?? undefined;
      } while (cursor);
      return ids;
    },
    staleTime: 30_000,
  });

/** The manifest entries of the processors that wrote `seriesId` and the series it derives from. */
function chainEntries(
  index: ProjectIndex,
  seriesId: string,
  entryOf: ReadonlyMap<string, string>,
): Set<string> {
  const entries = new Set<string>();
  let current = index.series.get(seriesId);
  for (let step = 0; current && step < CHAIN_DEPTH; step++) {
    const from = current.meta.derivedFrom;
    if (!from) break;
    const entry = entryOf.get(from.processor);
    if (entry) entries.add(entry);
    current = index.series.get(from.series);
  }
  return entries;
}

/**
 * Chaining (architecture §39): starts the on-upload processors of each derived series not
 * chained yet, as an upload does for new series, then records it chained. A processor whose
 * entry already wrote a series of its derivation chain is skipped, so chains cannot loop; a job
 * the server already holds (`job-exists`, another tab or member) counts as started. A series
 * whose jobs could not all be created stays pending, for the next pass. Only series the index
 * verified (their signed `derivedFrom`) are chained; nothing runs without `jobs.run`.
 */
export async function chainDerivedSeries(
  queryClient: QueryClient,
  project: Project,
  manifest: Manifest | undefined,
  index: ProjectIndex,
): Promise<TriggerReport> {
  const started = new Map<string, number>();
  const failed = new Map<string, unknown>();
  if (!project.membership?.permissions.includes("jobs.run")) {
    return { started, failed, notAllowed: [] };
  }
  let pending: string[];
  let processors: Processor[];
  try {
    pending = await queryClient.fetchQuery({ ...chainPendingQuery(project.id), staleTime: 0 });
    if (pending.length === 0) return { started, failed, notAllowed: [] };
    processors = await queryClient.fetchQuery({ ...processorsQuery(project.id), staleTime: 0 });
  } catch (error) {
    return { started, failed, notAllowed: [], error };
  }
  const entryOf = new Map(processors.map((p) => [p.id, p.processor]));
  const fitting: { processor: Processor; descriptor: ProcessorDescriptor }[] = [];
  for (const processor of onUploadProcessors(processors, manifest)) {
    try {
      const descriptor = await verifiedDescriptor(queryClient, project.id, processor);
      if (descriptor.triggers.includes("on-upload") && descriptor.inputs.level === "series") {
        fitting.push({ processor, descriptor });
      }
    } catch (error) {
      failed.set(processor.processor, error);
    }
  }
  for (const seriesId of pending) {
    const entry = index.series.get(seriesId);
    if (!entry?.meta.derivedFrom) continue;
    const chain = chainEntries(index, seriesId, entryOf);
    let complete = failed.size === 0;
    for (const { processor, descriptor } of fitting) {
      if (!descriptor.inputs.modalities.includes(entry.plugin)) continue;
      if (chain.has(processor.processor)) continue;
      const parameters = initialValues(parameterForm(descriptor.parameters));
      try {
        await runJob(
          queryClient,
          project.id,
          processor,
          [{ kind: "series", id: seriesId }],
          parameters,
          undefined,
          "on-upload",
        );
        started.set(descriptor.name, (started.get(descriptor.name) ?? 0) + 1);
      } catch (error) {
        if (alreadyStarted(error)) continue;
        complete = false;
        if (!failed.has(descriptor.name)) failed.set(descriptor.name, error);
      }
    }
    if (!complete) continue;
    try {
      unwrap(
        await api.POST("/v1/projects/{project_id}/series/{series_id}/chained", {
          params: { path: { project_id: project.id, series_id: seriesId } },
        }),
      );
    } catch (error) {
      if (!failed.has(seriesId)) failed.set(seriesId, error);
    }
  }
  await queryClient.invalidateQueries({ queryKey: chainPendingQuery(project.id).queryKey });
  return { started, failed, notAllowed: [] };
}
