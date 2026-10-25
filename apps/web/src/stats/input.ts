/**
 * What the statistics worker reads, made from what the page decrypted: the manifest's
 * tasks with the scale their type compares on, every reader's opinion (and each consensus) as a
 * plain value, and the dataset's rows from the project index. Drafts are no one's opinion and
 * stay out, as in a consensus; corrections (a task's second stage) are no independent opinion and
 * stay out too.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { authorUnverified, type OpenedAnnotation, taskIdOf } from "../annotate/api.ts";
import { isConsensus, readerKey, ruleOf } from "../annotate/consensus.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import type { DatasetRows, StatsInput, StatsOpinion, StatsTask, TaskKind } from "./compute.ts";

const OPINION = new Set(["submitted", "proposal"]);

/** The manifest's tasks as the statistics compare them. */
export function statsTasks(manifest: Manifest, registry: PluginRegistry): StatsTask[] {
  return manifest.tasks.map((task) => {
    const type = registry.annotationType(task.type);
    const config = type?.config.validate(task.config ?? {});
    const valid = config?.ok ? config.value : undefined;
    let kind: TaskKind = "none";
    let categories: string[] = [];
    if (type?.labelmap) {
      kind = "mask";
      categories = valid === undefined ? [] : type.labelmap.labels(valid).map(({ id }) => id);
    } else if (type?.shape) {
      kind = "shape";
      categories = valid === undefined ? [] : type.shape.labels(valid).map(({ id }) => id);
    } else if (type?.agreement) {
      kind = type.agreement.scale;
      categories =
        valid === undefined ? [] : (type.agreement.categories?.(valid) ?? []).map(({ id }) => id);
    }
    return {
      id: task.id,
      level: task.level,
      ...(task.modality !== undefined && { modality: task.modality }),
      readers: task.readers ?? 1,
      kind,
      categories,
      rule: ruleOf(task, type),
    };
  });
}

/** An annotation as the statistics read it; undefined when it is no opinion or does not open. */
export function statsOpinion(
  opened: OpenedAnnotation,
  task: StatsTask | undefined,
  registry: PluginRegistry,
): StatsOpinion | undefined {
  const { row, body, payload } = opened;
  if (
    !task ||
    row.deletedAt !== null ||
    !OPINION.has(row.status) ||
    row.correction ||
    body === undefined ||
    // Its writer did not sign it (YGG1 1.7 §6.5): not counted as its author's opinion.
    authorUnverified(opened)
  ) {
    return undefined;
  }
  const type = registry.annotationType(row.type);
  const base = {
    id: row.id,
    task: task.id,
    target: row.target.id,
    reader: isConsensus(row) ? "" : readerKey(row),
    consensus: isConsensus(row),
    done: row.status === "submitted" && row.provenance.actor.kind === "user",
    site: row.siteId,
    series: row.seriesId,
    date: Date.parse(row.modified),
  };
  if (task.kind === "mask" && type?.labelmap) {
    return { ...base, labels: type.labelmap.segments(body as never).map(({ label }) => label) };
  }
  if (task.kind === "shape" && type?.shape) {
    if (!payload?.selector) return undefined;
    return {
      ...base,
      shape: { label: type.shape.label(body as never), selector: payload.selector },
    };
  }
  if (type?.agreement && task.kind !== "none") {
    return { ...base, value: type.agreement.value(body as never) };
  }
  return { ...base };
}

/** The project index's rows the dataset figures count. */
export function datasetRows(index: ProjectIndex): DatasetRows {
  return {
    patients: [...index.patients.values()].map(({ id, siteId }) => ({ id, site: siteId })),
    studies: [...index.studies.values()].map(({ id, patientId, siteId, meta }) => ({
      id,
      patient: patientId,
      site: siteId,
      ...(meta.timepoint !== undefined && { timepoint: meta.timepoint }),
    })),
    series: [...index.series.values()].flatMap(({ id, studyId, siteId, modality, assetCount }) => {
      const study = index.studies.get(studyId);
      return study
        ? [
            {
              id,
              study: studyId,
              patient: study.patientId,
              site: siteId,
              modality,
              images: assetCount,
            },
          ]
        : [];
    }),
  };
}

/** Everything the worker reads, but the mask comparisons (made on request). */
export function statsInput(
  manifest: Manifest,
  registry: PluginRegistry,
  annotations: readonly OpenedAnnotation[],
  index: ProjectIndex,
): StatsInput {
  const tasks = statsTasks(manifest, registry);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const opinions = annotations.flatMap((opened) => {
    const opinion = statsOpinion(opened, byId.get(taskIdOf(opened.row.task)), registry);
    return opinion ? [opinion] : [];
  });
  return { tasks, opinions, dataset: datasetRows(index), masks: [] };
}
