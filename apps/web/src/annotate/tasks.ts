/**
 * Which tasks the panel shows (spec §12): for the open item, the tasks of each level on its path
 * (patient, study, series, and an image of the series), in manifest order, series- and
 * asset-level tasks only for the series' modality entry. A task of a built-in type withdrawn since
 * (relations, #172), which a later manifest may keep (#180), is left out: nobody can answer it.
 * Region-level tasks annotate what a
 * reader draws: a section lists those of the shapes and masks it is asked to show (the
 * selected shape, saved masks) under them, and every shape and mask of the reader's has their slots.
 *
 * Geometry tasks (types with a `shape`) have one slot per shape the reader drew, from the server
 * and from drafts kept on the device; other tasks have one slot per target.
 *
 * A second reading of a hidden repeat item (`OpenItem.repeat`, manifest `repeat`) shows its
 * target's repeated tasks alone, with the confidence tasks rating them, whose slots are `reading`
 * 2 under keys of their own.
 */
import type { PluginRegistry, TargetPath } from "@yggdrasil/plugin-api";
import type { Manifest, Selector, Task } from "@yggdrasil/specs";
import type { Located } from "../workspace/worklist.ts";
import type { Target } from "./api.ts";
import {
  frameKey,
  type LocalDraft,
  readingKey,
  type SlotInfo,
  shapeKey,
  slotKey,
} from "./session.ts";

export type SectionLevel = "patient" | "study" | "series" | "asset";

/** A shape or a mask of the reader's, which region-level tasks annotate. */
export interface RegionParent {
  /** Its slot key in the annotation session. */
  readonly key: string;
  /** The geometry or labelmap task it answers. */
  readonly taskId: string;
  /** Its annotation ID: the region answers' target. */
  readonly id: string;
  /** What it lies on: the section's target. */
  readonly targetId: string;
  /** The kind of target it lies on: on an image, its region answers' show-if reads that image. */
  readonly targetKind?: Target["kind"];
}

/** The region-level tasks of one shape or mask, shown under it. */
export interface RegionSection {
  readonly parent: RegionParent;
  readonly target: Target;
  readonly tasks: readonly Task[];
}

/** One target of the open item and its tasks. */
export interface Section {
  readonly level: SectionLevel;
  readonly target: Target;
  readonly tasks: readonly Task[];
  /** The region-level tasks of the shapes and masks shown on this target. */
  readonly regions?: readonly RegionSection[];
  /**
   * Tasks whose masks are masks of single video frames, with the annotated frame the
   * player is on (null: none). Their slot on screen is that frame's.
   */
  readonly frames?: ReadonlyMap<string, number | null>;
  /** Tasks read a second time on this target (hidden repeat items): their slots are `reading` 2. */
  readonly repeat?: ReadonlySet<string>;
}

/**
 * An item the queue brought back for a second reading (manifest `repeat`): its target and the
 * tasks that read it again.
 */
export interface RepeatReading {
  readonly target: string;
  readonly tasks: readonly string[];
}

/** The open item's path, with the image chosen in its series. */
export interface OpenItem extends Located {
  readonly assetId?: string;
  /**
   * The second reading on screen, when its target is on the path: the panel then shows only
   * that target's repeated tasks, and none of the first readings.
   */
  readonly repeat?: RepeatReading;
}

export function pathOf(item: OpenItem): TargetPath {
  return {
    patient: item.patient?.id,
    study: item.study?.id,
    series: item.series?.id,
    asset: item.series ? item.assetId : undefined,
  };
}

/** The region-level tasks whose `regionOf` names `taskId`, in manifest order. */
export function regionTasksOf(manifest: Manifest, taskId: string): Task[] {
  return manifest.tasks.filter((task) => task.level === "region" && task.regionOf === taskId);
}

/**
 * The sections of the open item that have tasks, from the patient down. A section that holds a
 * parent of `shown` (the selected shape, a saved mask) lists that parent's region-level tasks.
 */
export function sectionsOf(
  manifest: Manifest,
  registry: PluginRegistry,
  item: OpenItem,
  shown: readonly RegionParent[] = [],
): Section[] {
  const modality = item.series?.modality;
  const of = (level: SectionLevel) =>
    manifest.tasks.filter(
      (task) =>
        task.level === level &&
        (level === "patient" || level === "study" || task.modality === modality) &&
        !withdrawnType(task, registry),
    );
  const sections: Section[] = [];
  const add = (level: SectionLevel, id: string | undefined) => {
    const tasks = of(level);
    if (!id || tasks.length === 0) return;
    const regions = shown
      .filter((parent) => parent.targetId === id && tasks.some((task) => task.id === parent.taskId))
      .map(
        (parent): RegionSection => ({
          parent,
          target: { kind: "annotation", id: parent.id },
          tasks: regionTasksOf(manifest, parent.taskId),
        }),
      )
      .filter((region) => region.tasks.length > 0);
    sections.push({
      level,
      target: { kind: level, id },
      tasks,
      ...(regions.length > 0 && { regions }),
    });
  };
  add("patient", item.patient?.id);
  add("study", item.study?.id);
  add("series", item.series?.id);
  if (item.series) add("asset", item.assetId);
  const { repeat } = item;
  if (!repeat) return sections;
  // A second reading: the repeated tasks of its target, alone, with the confidence tasks that
  // rate them (the rating is asked again).
  const again = (id: string | undefined) =>
    id !== undefined &&
    repeat.tasks.includes(id) &&
    manifest.tasks.some((task) => task.id === id && task.repeat !== undefined);
  return sections.flatMap((section) => {
    if (section.target.id !== repeat.target) return [];
    const tasks = section.tasks.filter((task) => again(task.id) || again(task.confidenceOf));
    if (tasks.length === 0) return [];
    const { regions: _, ...rest } = section;
    return [{ ...rest, tasks, repeat: new Set(tasks.map((task) => task.id)) }];
  });
}

/**
 * Whether a task's type is a built-in one (`ygg.`) this app no longer has. A catalog plugin's
 * type that did not load is not: its task stays, and says it cannot be shown, for an admin to act.
 */
export function withdrawnType(task: Task, registry: PluginRegistry): boolean {
  return task.type.startsWith("ygg.") && registry.annotationType(task.type) === undefined;
}

/** Whether the series has asset-level tasks, so the panel offers a choice of image. */
export function hasAssetTasks(manifest: Manifest, modality: string | undefined): boolean {
  return manifest.tasks.some((task) => task.level === "asset" && task.modality === modality);
}

/** Whether a task's annotations are shapes (its type has a `shape`). */
export type IsShape = (task: Task) => boolean;

/** The whole-target selector a task's payloads carry (labelmaps; of video frame `frame`), if any. */
export type SelectorOf = (task: Task, frame?: number) => Selector | undefined;

const infoOf = (
  manifest: Manifest,
  task: Task,
  target: Target,
  shape?: string,
  selector?: Selector,
  frame?: number,
  reading?: 2,
): SlotInfo => ({
  taskId: task.id,
  taskRef: `${task.id}@${manifest.manifestVersion}`,
  type: task.type,
  target,
  ...(shape !== undefined && { shape }),
  ...(selector && { selector }),
  ...(frame !== undefined && { frame }),
  ...(reading === 2 && { reading }),
});

/** The slots of the sections' tasks other than geometry tasks: one per task and target. */
export function slotsOf(
  manifest: Manifest,
  sections: readonly Section[],
  isShape: IsShape = () => false,
  selectorOf: SelectorOf = () => undefined,
): SlotInfo[] {
  return sections.flatMap((section) =>
    section.tasks
      .filter((task) => !isShape(task))
      .flatMap((task) => {
        if (!section.frames?.has(task.id)) {
          const reading = section.repeat?.has(task.id) ? 2 : undefined;
          return [
            infoOf(manifest, task, section.target, undefined, selectorOf(task), undefined, reading),
          ];
        }
        // A video's frames' masks: the slot of the annotated frame on screen.
        const frame = section.frames.get(task.id);
        return frame === null || frame === undefined
          ? []
          : [infoOf(manifest, task, section.target, undefined, selectorOf(task, frame), frame)];
      }),
  );
}

/** A video frame's mask of the reader's: its task, target and frame. */
export interface FrameRef {
  readonly taskId: string;
  readonly targetId: string;
  readonly frame: number;
}

/**
 * The slots of the sections' video frame mask tasks: one per frame the reader has a mask
 * of, on the server or kept on this device (`frames`).
 */
export function frameSlotsOf(
  manifest: Manifest,
  sections: readonly Section[],
  frames: readonly FrameRef[],
  selectorOf: SelectorOf,
): SlotInfo[] {
  const infos: SlotInfo[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    for (const task of section.tasks) {
      if (!section.frames?.has(task.id)) continue;
      for (const ref of frames) {
        if (ref.taskId !== task.id || ref.targetId !== section.target.id) continue;
        const key = frameKey(task.id, section.target.id, ref.frame);
        if (seen.has(key)) continue;
        seen.add(key);
        infos.push(
          infoOf(manifest, task, section.target, undefined, selectorOf(task, ref.frame), ref.frame),
        );
      }
    }
  }
  return infos;
}

/**
 * The slots of the region-level tasks of `parents` (every shape and mask of the reader's on the
 * open item): one per task and parent, for the tasks `answerable` renders as fields.
 */
export function regionSlotsOf(
  manifest: Manifest,
  parents: readonly RegionParent[],
  answerable: (task: Task) => boolean = () => true,
): SlotInfo[] {
  return parents.flatMap((parent) =>
    regionTasksOf(manifest, parent.taskId)
      .filter(answerable)
      .map((task) => infoOf(manifest, task, { kind: "annotation", id: parent.id })),
  );
}

/** A shape of the reader's on the server: its task, target and ID. */
export interface ShapeRef {
  readonly taskId: string;
  readonly targetId: string;
  readonly id: string;
}

/**
 * The slots of the sections' geometry tasks: one per shape of the reader's on the server
 * (`mine`), and one per shape only drafted on this device.
 */
export function shapeSlotsOf(
  manifest: Manifest,
  sections: readonly Section[],
  isShape: IsShape,
  mine: readonly ShapeRef[],
  drafts: readonly LocalDraft[],
): SlotInfo[] {
  const infos: SlotInfo[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    for (const task of section.tasks.filter(isShape)) {
      const on = (taskId: string, targetId: string) =>
        taskId === task.id && targetId === section.target.id;
      const ids = [
        ...mine.filter((ref) => on(ref.taskId, ref.targetId)).map((ref) => ref.id),
        ...drafts.filter((draft) => on(draft.taskId, draft.target.id)).map((draft) => draft.id),
      ];
      for (const id of ids) {
        const key = shapeKey(task.id, section.target.id, id);
        if (seen.has(key)) continue;
        seen.add(key);
        infos.push(infoOf(manifest, task, section.target, id));
      }
    }
  }
  return infos;
}

/** The slot info of a new shape of `task` on `target`. */
export const newShapeInfo = (
  manifest: Manifest,
  task: Task,
  target: Target,
  id: string,
): SlotInfo & { readonly shape: string } => ({ ...infoOf(manifest, task, target), shape: id });

/**
 * A task's slot key on a section's target; for a video's frames' masks, the key of the annotated
 * frame on screen (one that names no slot when the player is on none).
 */
export function keyOf(section: Section, task: Task): string {
  if (section.frames?.has(task.id)) {
    const frame = section.frames.get(task.id);
    return frame === null || frame === undefined
      ? `${slotKey(task.id, section.target.id)}#none`
      : frameKey(task.id, section.target.id, frame);
  }
  return readingKey(slotKey(task.id, section.target.id), section.repeat?.has(task.id) ? 2 : 1);
}
