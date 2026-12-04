/**
 * What the statistics worker reads, made from what the page decrypted: the manifest's
 * tasks with the scale or comparison their type declares, every reader's opinion (and each
 * consensus) as a plain value with its extent, the pairwise comparisons types compute from their
 * bodies, and the dataset's rows from the project index. Drafts are no one's opinion and stay
 * out, as in a consensus; corrections (a task's second stage) are no independent opinion and stay
 * out too, but for each place's final correction, which readers are measured against apart.
 * Plugins' functions run here, on the page, since the worker has no plugins.
 */
import { indexToWorld } from "@yggdrasil/cornerstone/geometry";
import { measureSelector } from "@yggdrasil/cornerstone/measure";
import {
  type AnnotationTypePlugin,
  type ExtentPart,
  type LabelmapSegmentRef,
  type LabelOverlap,
  type PluginRegistry,
  shapeKind,
} from "@yggdrasil/plugin-api";
import type {
  Manifest,
  Measurements,
  Selector,
  SeriesMeta,
  VolumeGeometry,
} from "@yggdrasil/specs";
import { authorUnverified, isImported, type OpenedAnnotation, taskIdOf } from "../annotate/api.ts";
import { isConsensus, readerKey, ruleOf } from "../annotate/consensus.ts";
import { isConfidenceTask, isSecondReading } from "../annotate/research.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import {
  type Adoption,
  againKey,
  CORRECTION,
  type ConfidenceRating,
  type DatasetRows,
  type Dismissal,
  type PairComparison,
  REFERENCE,
  type ResearchInput,
  type StatsInput,
  type StatsOpinion,
  type StatsTask,
  type TaskKind,
} from "./compute.ts";
import { dice } from "./metrics.ts";
import { pointDistances, shapeOverlap } from "./shapes.ts";

const OPINION = new Set(["submitted", "proposal"]);

/** The manifest's tasks as the statistics compare them. */
export function statsTasks(manifest: Manifest, registry: PluginRegistry): StatsTask[] {
  // Readers' self-rated confidence is no annotation task to agree on.
  return manifest.tasks
    .filter((task) => !isConfidenceTask(task))
    .map((task) => {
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
      if (type?.shape) {
        // A shape compared by distance (points), or not at all (lines, angles: measurements).
        if (type.compare?.measure === "distance") kind = "distance";
        else if (type.compare?.measure !== "overlap") kind = "none";
      } else if (!type?.labelmap && !type?.agreement && type?.compare) {
        // Compared from its bodies (intervals, tagged frames, events).
        kind = type.compare.measure;
      }
      return {
        id: task.id,
        level: task.level,
        ...(task.modality !== undefined && { modality: task.modality }),
        readers: task.readers ?? 1,
        kind,
        categories,
        rule: ruleOf(task, type),
        ...(type?.extent && { extent: type.extent.kind }),
        ...(task.correction && { correction: true }),
      };
    });
}

/** An annotation as the statistics read it; undefined when it is no opinion or does not open. */
export function statsOpinion(
  opened: OpenedAnnotation,
  task: StatsTask | undefined,
  registry: PluginRegistry,
  context: OpinionContext = {},
): StatsOpinion | undefined {
  const { row, body, payload } = opened;
  if (
    !task ||
    row.deletedAt !== null ||
    !OPINION.has(row.status) ||
    row.correction ||
    // A known answer is no reader's opinion (statistics measure readers against it apart).
    row.reference ||
    // Nor is a dataset's imported answer (`ygg annotate`), nor what an import superseded.
    isImported(row) ||
    row.superseded ||
    // Nor is a second reading (readers are measured against themselves with it apart).
    isSecondReading(row) ||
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
  if (type?.labelmap) {
    const segments = type.labelmap.segments(body as never);
    const frame = row.frame ?? undefined;
    const extent = maskExtent(segments, row.target.kind, () =>
      row.seriesId ? (context.geometryOf?.(row.seriesId) ?? null) : null,
    );
    return {
      ...base,
      labels: segments.map(({ label }) => label),
      ...(extent && { extent }),
      ...(frame !== undefined && { frame }),
    };
  }
  const config = taskConfig(type, context.config);
  if (type?.shape) {
    // A keyframe marking its track out of view (volume-v1 §8) is no shape.
    if (!payload?.selector || payload.outside === true) return undefined;
    const label = type.shape.label(body as never);
    const extent = shapeExtent(type, body, config, payload.selector, () =>
      row.seriesId ? (context.geometryOf?.(row.seriesId) ?? null) : null,
    );
    return {
      ...base,
      shape: { label, selector: payload.selector },
      labels: [label],
      ...(extent.length > 0 && { extent }),
    };
  }
  const extent = config.ok && type?.extent?.of ? type.extent.of(body as never, config.value) : [];
  const withExtent = { ...base, ...(extent.length > 0 && { extent }) };
  if (type?.agreement && task.kind !== "none") {
    return { ...withExtent, value: type.agreement.value(body as never) };
  }
  // Labels of a type compared from its bodies are those its extent names.
  const labels = [...new Set(extent.flatMap(({ label }) => (label === undefined ? [] : [label])))];
  return { ...withExtent, ...(labels.length > 0 && { labels }) };
}

/**
 * A mask's volume per label from the voxel counts its body holds (contracts 1.44.0), as reading
 * the mask gives it (`masks.ts`): millimetres cubed on a series' volume, pixels on an image.
 * Undefined when a segment has no count (an older mask, a processor's on an older SDK) or the
 * volume's geometry is unknown: the mask's voxels are then read on request.
 */
export function maskExtent(
  segments: readonly LabelmapSegmentRef[],
  target: string,
  geometry: () => VolumeGeometry | null,
): ExtentPart[] | undefined {
  if (segments.some(({ voxels }) => voxels === undefined)) return undefined;
  let voxel = 1;
  if (target === "series") {
    const found = geometry();
    if (!found) return undefined;
    const [sx, sy, sz] = found.spacing;
    voxel = sx * sy * sz;
  }
  const unit = target === "series" ? "mm3" : "px2";
  return segments.flatMap(({ label, voxels }) =>
    voxels ? [{ label, value: voxels * voxel, unit }] : [],
  );
}

type Plugin = AnnotationTypePlugin<unknown, unknown>;
type Config = { ok: true; value: unknown } | { ok: false };

/** What an opinion's extent may need besides the annotation. */
export interface OpinionContext {
  /** Its task's config, as the manifest has it. */
  readonly config?: unknown;
  /** A series' volume geometry, for shapes in voxels. */
  readonly geometryOf?: (series: string) => VolumeGeometry | null;
}

/** The validated config of a task, as its type reads it. */
function taskConfig(type: Plugin | undefined, config: unknown): Config {
  if (!type) return { ok: false };
  const result = type.config.validate(config ?? {});
  return result.ok ? { ok: true, value: result.value } : { ok: false };
}

/**
 * A shape's extent: what its type reads from the body (the measurements its client stored), else
 * its selector measured here (a shape stored without measurements); a mesh region's vertices.
 */
function shapeExtent(
  type: Plugin,
  body: unknown,
  config: Config,
  selector: Selector,
  geometry: () => VolumeGeometry | null,
): readonly ExtentPart[] {
  const extent = type.extent;
  const shape = type.shape;
  if (!extent || !shape) return [];
  const label = shape.label(body as never);
  if (extent.of && config.ok) {
    const parts = extent.of(body as never, config.value);
    if (parts.length > 0) return parts;
  }
  if (extent.kind === "count") {
    return selector.geometry?.type === "VertexSet"
      ? [{ label, value: selector.geometry.indices.length, unit: "1" }]
      : [];
  }
  const kind = shapeKind(shape);
  const measured: Measurements | undefined = measureSelector(
    kind,
    selector,
    selector.space === "voxel" ? geometry() : null,
  );
  const quantity =
    extent.kind === "area"
      ? measured?.area
      : extent.kind === "length"
        ? kind === "bidirectional"
          ? measured?.longAxis
          : measured?.length
        : undefined;
  return quantity ? [{ label, value: quantity.value, unit: quantity.unit }] : [];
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
    series: [...index.series.values()].flatMap(
      ({ id, studyId, siteId, modality, assetCount, meta }) => {
        const study = index.studies.get(studyId);
        if (!study) return [];
        const acquisition = acquisitionOf(meta);
        return [
          {
            id,
            study: studyId,
            patient: study.patientId,
            site: siteId,
            modality,
            images: assetCount,
            ...acquisition,
          },
        ];
      },
    ),
  };
}

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
const positive = (value: unknown): number | undefined => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? number : undefined;
};

/**
 * A series' scanner (manufacturer and model, from the de-identified header), in-plane pixel
 * spacing and slice thickness in millimetres (the header's, else the volume geometry's).
 */
export function acquisitionOf(meta: SeriesMeta): {
  scanner?: string;
  spacing?: number;
  thickness?: number;
} {
  const header = meta.header ?? {};
  const scanner = [first(header.Manufacturer), first(header.ManufacturerModelName)]
    .filter((part): part is string | number => part !== undefined && String(part).trim() !== "")
    .map((part) => String(part).trim())
    .join(" ");
  const spacing = positive(first(header.PixelSpacing)) ?? positive(meta.geometry?.spacing[0]);
  const thickness =
    positive(first(header.SliceThickness)) ??
    (meta.geometry && meta.geometry.dimensions[2] > 1
      ? positive(meta.geometry.spacing[2])
      : undefined);
  return {
    ...(scanner !== "" && { scanner }),
    ...(spacing !== undefined && { spacing }),
    ...(thickness !== undefined && { thickness }),
  };
}

/**
 * The final corrections (spec §6): on each task, target and video frame, the latest submitted
 * correction that opens and whose writer signed it.
 */
export function finalCorrections(
  annotations: readonly OpenedAnnotation[],
): Map<string, OpenedAnnotation> {
  const latest = new Map<string, OpenedAnnotation>();
  for (const opened of annotations) {
    const { row } = opened;
    if (
      !row.correction ||
      row.deletedAt !== null ||
      row.status !== "submitted" ||
      isSecondReading(row) ||
      opened.body === undefined ||
      authorUnverified(opened)
    ) {
      continue;
    }
    const place = correctionPlace(taskIdOf(row.task), row.target.id, row.frame ?? undefined);
    const held = latest.get(place);
    if (!held || held.row.modified < row.modified) latest.set(place, opened);
  }
  return latest;
}

/**
 * The known answer of task `task` on `target` (a video's masks: on `frame`) that readers are
 * measured against: the latest that counts as an opinion would (live, opened, signed).
 */
export function knownAnswerOf(
  annotations: readonly OpenedAnnotation[],
  task: string,
  target: string,
  frame?: number,
): OpenedAnnotation | undefined {
  let found: OpenedAnnotation | undefined;
  for (const opened of annotations) {
    const { row } = opened;
    if (
      !row.reference ||
      row.target.id !== target ||
      taskIdOf(row.task) !== task ||
      (row.frame ?? undefined) !== frame ||
      isConsensus(row) ||
      !OPINION_ROW({ ...opened, row: { ...row, reference: false } })
    ) {
      continue;
    }
    if (!found || found.row.modified < row.modified) found = opened;
  }
  return found;
}

/** The key of a task's place in `finalCorrections`. */
export const correctionPlace = (task: string, target: string, frame?: number) =>
  `${task}|${target}|${frame ?? ""}`;

/** Everything the worker reads, but the mask comparisons (made on request). */
export function statsInput(
  manifest: Manifest,
  registry: PluginRegistry,
  annotations: readonly OpenedAnnotation[],
  index: ProjectIndex,
): StatsInput {
  const tasks = statsTasks(manifest, registry);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const configs = new Map(manifest.tasks.map((task) => [task.id, task.config ?? {}]));
  const geometryOf = (series: string) => index.series.get(series)?.meta.geometry ?? null;
  const counted: { opened: OpenedAnnotation; opinion: StatsOpinion }[] = [];
  // Known answers, read as opinions under the reader key `REFERENCE`.
  const references: { opened: OpenedAnnotation; opinion: StatsOpinion }[] = [];
  // Second readings of hidden repeat items, under their readers' keys (compared from bodies
  // under `againKey`).
  const repeats: StatsOpinion[] = [];
  const again: { opened: OpenedAnnotation; opinion: StatsOpinion }[] = [];
  for (const opened of annotations) {
    const id = taskIdOf(opened.row.task);
    const context = { config: configs.get(id), geometryOf };
    if (opened.row.reference) {
      const known = statsOpinion(
        { ...opened, row: { ...opened.row, reference: false } },
        byId.get(id),
        registry,
        context,
      );
      if (known && !known.consensus) {
        references.push({ opened, opinion: { ...known, reader: REFERENCE, done: false } });
      }
      continue;
    }
    if (isSecondReading(opened.row)) {
      const second = statsOpinion(
        { ...opened, row: { ...opened.row, reading: 1 } },
        byId.get(id),
        registry,
        context,
      );
      if (second && !second.consensus) {
        repeats.push(second);
        again.push({ opened, opinion: { ...second, reader: againKey(second.reader) } });
      }
      continue;
    }
    const opinion = statsOpinion(opened, byId.get(id), registry, context);
    if (opinion) counted.push({ opened, opinion });
  }
  // Each place's final correction, under the reader key `CORRECTION`.
  const corrections: { opened: OpenedAnnotation; opinion: StatsOpinion }[] = [];
  for (const opened of finalCorrections(annotations).values()) {
    const id = taskIdOf(opened.row.task);
    const final = statsOpinion(
      { ...opened, row: { ...opened.row, correction: false } },
      byId.get(id),
      registry,
      { config: configs.get(id), geometryOf },
    );
    if (final && !final.consensus) {
      corrections.push({ opened, opinion: { ...final, reader: CORRECTION, done: false } });
    }
  }
  return {
    tasks,
    opinions: counted.map(({ opinion }) => opinion),
    dataset: datasetRows(index),
    masks: [],
    maskExtents: [],
    pairs: pairComparisons(
      tasks,
      [...counted, ...references, ...corrections, ...again],
      registry,
      configs,
      geometryOf,
    ),
    corrections: corrections.map(({ opinion }) => opinion),
    research: {
      references: references.map(({ opinion }) => opinion),
      repeats,
      ...confidenceRatings(manifest, registry, annotations, counted),
      arms: [],
      adoptions: adoptions(tasks, counted, registry, configs),
    },
  };
}

/**
 * The second readings of hidden repeat items of task `task` on `target` (a video's masks: on
 * `frame`) that count: live, opened, signed, not drafts.
 */
export function repeatsOf(
  annotations: readonly OpenedAnnotation[],
  task: string,
  target: string,
  frame?: number,
): OpenedAnnotation[] {
  return annotations.filter(
    (opened) =>
      isSecondReading(opened.row) &&
      opened.row.target.id === target &&
      taskIdOf(opened.row.task) === task &&
      (opened.row.frame ?? undefined) === frame &&
      OPINION_ROW({ ...opened, row: { ...opened.row, reading: 1 } }),
  );
}

/** The opinion of a member annotation that does not open or counts as no one's. */
const OPINION_ROW = (opened: OpenedAnnotation) =>
  opened.row.deletedAt === null &&
  OPINION.has(opened.row.status) &&
  !opened.row.correction &&
  !opened.row.reference &&
  !isSecondReading(opened.row) &&
  opened.body !== undefined &&
  !authorUnverified(opened);

/**
 * Readers' self-rated confidence (`confidenceOf` tasks): each rating with the reading it rates,
 * the shape it is a region of for a geometry task, else the reader's reading of the same target.
 */
export function confidenceRatings(
  manifest: Manifest,
  registry: PluginRegistry,
  annotations: readonly OpenedAnnotation[],
  counted: readonly { opened: OpenedAnnotation; opinion: StatsOpinion }[],
): Pick<ResearchInput, "levels" | "confidence"> {
  const levels: { task: string; levels: string[] }[] = [];
  const confidence: ConfidenceRating[] = [];
  const raters = new Map<string, { of: string; value: (body: unknown) => unknown }>();
  for (const task of manifest.tasks) {
    if (task.confidenceOf === undefined) continue;
    const type = registry.annotationType(task.type);
    const config = type?.config.validate(task.config ?? {});
    if (!type?.agreement || !config?.ok) continue;
    const agreement = type.agreement;
    const scale = (agreement.categories?.(config.value) ?? []).map(({ id }) => id);
    levels.push({ task: task.confidenceOf, levels: scale });
    raters.set(task.id, { of: task.confidenceOf, value: (body) => agreement.value(body as never) });
  }
  if (raters.size === 0) return { levels, confidence };
  const byId = new Map(counted.map(({ opinion }) => [opinion.id, opinion]));
  // task → target → reader → the latest reading
  const latest = new Map<string, StatsOpinion>();
  for (const { opinion } of counted) {
    if (opinion.consensus) continue;
    const key = `${opinion.task}\u0000${opinion.target}\u0000${opinion.reader}`;
    const found = latest.get(key);
    if (!found || found.date < opinion.date) latest.set(key, opinion);
  }
  for (const opened of annotations) {
    const rater = raters.get(taskIdOf(opened.row.task));
    if (!rater || !OPINION_ROW(opened) || isConsensus(opened.row)) continue;
    const level = rater.value(opened.body);
    const scale = levels.find((l) => l.task === rater.of)?.levels ?? [];
    if (typeof level !== "string" || !scale.includes(level)) continue;
    const reader = readerKey(opened.row);
    const target = opened.row.target.id;
    const shape = byId.get(target);
    const reading =
      shape && shape.task === rater.of && shape.reader === reader
        ? shape
        : latest.get(`${rater.of}\u0000${target}\u0000${reader}`);
    if (!reading) continue;
    confidence.push({
      task: rater.of,
      reading: reading.id,
      reader,
      level,
      rank: scale.indexOf(level),
    });
  }
  return { levels, confidence };
}

const sortedValue = (value: StatsOpinion["value"]) =>
  Array.isArray(value) ? JSON.stringify([...value].sort()) : JSON.stringify(value);

/**
 * The live processor proposals among `annotations`, each with how many members dismissed it
 * (`counts`, by annotation ID: the server's `proposal-dismissals/counts`).
 */
export function dismissals(
  annotations: readonly OpenedAnnotation[],
  counts: ReadonlyMap<string, number>,
): Dismissal[] {
  return annotations
    .filter(({ row }) => row.deletedAt === null && row.provenance.actor.kind === "processor")
    .map(({ row }) => ({
      task: taskIdOf(row.task),
      target: row.target.id,
      processor: readerKey(row),
      readers: counts.get(row.id) ?? 0,
    }));
}

/**
 * Members' readings made from a processor's proposal (`provenance.derivedFrom` naming it), each
 * with how much it changed: the same answer or not, the Dice of shapes and of types compared by
 * overlap. Masks are measured once "Compare masks" has read them (`humanAi.ts`).
 */
export function adoptions(
  tasks: readonly StatsTask[],
  counted: readonly { opened: OpenedAnnotation; opinion: StatsOpinion }[],
  registry: PluginRegistry,
  configs: ReadonlyMap<string, unknown>,
): Adoption[] {
  const byId = new Map(counted.map((entry) => [entry.opinion.id, entry]));
  const kinds = new Map(tasks.map((task) => [task.id, task.kind]));
  const out: Adoption[] = [];
  for (const { opened, opinion } of counted) {
    if (opinion.consensus || opinion.reader.startsWith("processor:")) continue;
    for (const id of opened.row.provenance.derivedFrom ?? []) {
      const source = byId.get(id);
      if (!source || source.opinion.task !== opinion.task) continue;
      if (!source.opinion.reader.startsWith("processor:")) continue;
      const kind = kinds.get(opinion.task);
      const base = {
        task: opinion.task,
        target: opinion.target,
        reader: opinion.reader,
        processor: source.opinion.reader,
        date: opinion.date,
        ...(opinion.frame !== undefined && { frame: opinion.frame }),
      };
      if (
        (kind === "nominal" || kind === "ordinal" || kind === "set" || kind === "interval") &&
        opinion.value !== undefined &&
        source.opinion.value !== undefined
      ) {
        out.push({
          ...base,
          same: sortedValue(opinion.value) === sortedValue(source.opinion.value),
        });
      } else if (kind === "shape" && opinion.shape && source.opinion.shape) {
        const found = dice(shapeOverlap([opinion.shape.selector], [source.opinion.shape.selector]));
        out.push({ ...base, ...(found !== null && { dice: found }) });
      } else if (kind === "overlap") {
        const type = registry.annotationType(opened.row.type);
        const config = type?.config.validate(configs.get(opinion.task) ?? {});
        const of = type?.compare?.measure === "overlap" ? type.compare.of : undefined;
        if (!of || !config?.ok || opened.body === undefined || source.opened.body === undefined) {
          out.push(base);
          continue;
        }
        const parts = of(
          opened.body as never,
          source.opened.body as never,
          config.value,
        ) as readonly LabelOverlap[];
        const sum = parts.reduce(
          (total, p) => ({ a: total.a + p.a, b: total.b + p.b, both: total.both + p.both }),
          { a: 0, b: 0, both: 0 },
        );
        const found = dice(sum);
        out.push({ ...base, ...(found !== null && { dice: found }) });
      } else {
        out.push(base);
      }
      break;
    }
  }
  return out;
}

/**
 * Each pair of readers' comparison on a target, for tasks compared by overlap or by distance:
 * from their bodies where the type compares them (`compare.of`), else, for shapes compared by
 * distance (points), from their selectors. A reader with several annotations of a type compared
 * from bodies is compared by the latest; a reader's points are all compared.
 */
export function pairComparisons(
  tasks: readonly StatsTask[],
  counted: readonly { opened: OpenedAnnotation; opinion: StatsOpinion }[],
  registry: PluginRegistry,
  configs: ReadonlyMap<string, unknown>,
  geometryOf: (series: string) => VolumeGeometry | null,
): PairComparison[] {
  const compared = new Map(
    tasks.filter((t) => t.kind === "overlap" || t.kind === "distance").map((t) => [t.id, t]),
  );
  // task → target → reader → annotations
  const groups = new Map<string, Map<string, Map<string, OpenedAnnotation[]>>>();
  for (const { opened, opinion } of counted) {
    if (opinion.consensus || !compared.has(opinion.task)) continue;
    let targets = groups.get(opinion.task);
    if (!targets) {
      targets = new Map();
      groups.set(opinion.task, targets);
    }
    let readers = targets.get(opinion.target);
    if (!readers) {
      readers = new Map();
      targets.set(opinion.target, readers);
    }
    const list = readers.get(opinion.reader);
    if (list) list.push(opened);
    else readers.set(opinion.reader, [opened]);
  }
  const out: PairComparison[] = [];
  for (const [taskId, targets] of groups) {
    const task = compared.get(taskId) as StatsTask;
    for (const [target, readers] of targets) {
      const keys = [...readers.keys()].sort();
      if (keys.length < 2) continue;
      const first = readers.get(keys[0] as string)?.[0];
      const type = first ? registry.annotationType(first.row.type) : undefined;
      const compare = type?.compare;
      if (!type || !compare) continue;
      const config = type.config.validate(configs.get(taskId) ?? {});
      for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          const a = keys[i] as string;
          const b = keys[j] as string;
          const left = readers.get(a) ?? [];
          const right = readers.get(b) ?? [];
          if (compare.of) {
            if (!config.ok) continue;
            const x = latest(left)?.body;
            const y = latest(right)?.body;
            if (x === undefined || y === undefined) continue;
            const found = compare.of(x as never, y as never, config.value);
            out.push(
              compare.measure === "overlap"
                ? { task: task.id, target, a, b, overlaps: found as PairComparison["overlaps"] }
                : { task: task.id, target, a, b, distances: found as PairComparison["distances"] },
            );
          } else if (compare.measure === "distance" && type.shape) {
            const shape = type.shape;
            const positions = (list: readonly OpenedAnnotation[]) =>
              list.flatMap(({ row, body, payload }) => {
                if (!payload?.selector || body === undefined) return [];
                const label = shape.label(body as never);
                return pointsOf(payload.selector, label, () =>
                  row.seriesId ? geometryOf(row.seriesId) : null,
                );
              });
            out.push({
              task: task.id,
              target,
              a,
              b,
              distances: pointDistances(positions(left), positions(right)),
            });
          }
        }
      }
    }
  }
  return out;
}

const latest = (list: readonly OpenedAnnotation[]) =>
  [...list].sort((x, y) => Date.parse(y.row.modified) - Date.parse(x.row.modified))[0];

/** A point selector's position, in millimetres where the space has them, else pixels. */
function pointsOf(
  selector: Selector,
  label: string,
  geometry: () => VolumeGeometry | null,
): { label: string; plane: string; at: readonly number[]; unit: string }[] {
  const g = selector.geometry;
  if (g?.type !== "Point") return [];
  const p = g.coordinates as readonly number[];
  if (selector.space === "pixel") {
    return [{ label, plane: `pixel:${selector.frame ?? 0}`, at: p, unit: "px" }];
  }
  if (selector.space === "slide") {
    return [{ label, plane: `slide:${selector.plane ?? 0}`, at: p, unit: "px" }];
  }
  if (selector.space === "voxel") {
    const volume = geometry();
    return volume
      ? [
          {
            label,
            plane: "series",
            at: indexToWorld(volume, [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]),
            unit: "mm",
          },
        ]
      : [];
  }
  if (selector.space === "mesh") return [];
  return [{ label, plane: `lps:${selector.frameOfReference}`, at: p, unit: "mm" }];
}

/**
 * The dataset rows a snapshot names: its patients, studies and series (each series' image count
 * stays the index's).
 */
export function snapshotRows(rows: DatasetRows, objects: ReadonlySet<string>): DatasetRows {
  return {
    patients: rows.patients.filter((row) => objects.has(row.id)),
    studies: rows.studies.filter((row) => objects.has(row.id)),
    series: rows.series.filter((row) => objects.has(row.id)),
  };
}
