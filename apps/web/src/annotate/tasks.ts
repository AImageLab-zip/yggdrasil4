/**
 * Which tasks the panel shows (spec §12): for the open item, the tasks of each level on its path
 * (patient, study, series, and an image of the series), in manifest order, series- and
 * asset-level tasks only for the series' modality entry. Region-level tasks annotate what a
 * reader draws, so they come with the drawing tools (WP-27, WP-28), not here.
 */
import type { TargetPath } from "@yggdrasil/plugin-api";
import type { Manifest, Task } from "@yggdrasil/specs";
import type { Located } from "../workspace/worklist.ts";
import type { Target } from "./api.ts";
import { type SlotInfo, slotKey } from "./session.ts";

export type SectionLevel = "patient" | "study" | "series" | "asset";

/** One target of the open item and its tasks. */
export interface Section {
  readonly level: SectionLevel;
  readonly target: Target;
  readonly tasks: readonly Task[];
}

/** The open item's path, with the image chosen in its series. */
export interface OpenItem extends Located {
  readonly assetId?: string;
}

export function pathOf(item: OpenItem): TargetPath {
  return {
    patient: item.patient?.id,
    study: item.study?.id,
    series: item.series?.id,
    asset: item.series ? item.assetId : undefined,
  };
}

/** The sections of the open item that have tasks, from the patient down. */
export function sectionsOf(manifest: Manifest, item: OpenItem): Section[] {
  const modality = item.series?.modality;
  const of = (level: SectionLevel) =>
    manifest.tasks.filter(
      (task) =>
        task.level === level &&
        (level === "patient" || level === "study" || task.modality === modality),
    );
  const sections: Section[] = [];
  const add = (level: SectionLevel, id: string | undefined) => {
    const tasks = of(level);
    if (id && tasks.length > 0) sections.push({ level, target: { kind: level, id }, tasks });
  };
  add("patient", item.patient?.id);
  add("study", item.study?.id);
  add("series", item.series?.id);
  if (item.series) add("asset", item.assetId);
  return sections;
}

/** Whether the series has asset-level tasks, so the panel offers a choice of image. */
export function hasAssetTasks(manifest: Manifest, modality: string | undefined): boolean {
  return manifest.tasks.some((task) => task.level === "asset" && task.modality === modality);
}

export function slotsOf(manifest: Manifest, sections: readonly Section[]): SlotInfo[] {
  return sections.flatMap((section) =>
    section.tasks.map((task) => ({
      taskId: task.id,
      taskRef: `${task.id}@${manifest.manifestVersion}`,
      type: task.type,
      target: section.target,
    })),
  );
}

export const keyOf = (section: Section, task: Task) => slotKey(task.id, section.target.id);
