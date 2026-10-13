/**
 * Region-level answers (spec §6, WP-55): tasks whose `regionOf` names a geometry or labelmap task
 * annotate the reader's shapes and masks. Their slots target the parent annotation
 * (`{kind: "annotation", id}`); a parent's required region tasks count toward its section's
 * completion, and a shape still missing one is marked in the shape list and the viewer.
 */
import type { AnswerLookup, ConditionValue, PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest, Task } from "@yggdrasil/specs";
import { type FieldContext, type ResolvedField, resolveFields } from "../fields/check.ts";
import { type SlotState, slotKey } from "./session.ts";
import type { RegionParent } from "./tasks.ts";

/**
 * The reader's shapes and saved masks among `slots` that region tasks could annotate: shapes once
 * drawn (their annotation ID is fixed when they are), masks once on the server (a mask's ID is only
 * settled by its first save).
 */
export function regionParents(
  slots: ReadonlyMap<string, SlotState>,
  isMask: (taskId: string) => boolean = () => false,
): RegionParent[] {
  const parents: RegionParent[] = [];
  for (const [key, state] of slots) {
    const { info } = state;
    if (info.target.kind === "annotation" || state.value === undefined) continue;
    const shape = info.shape !== undefined;
    const mask = !shape && isMask(info.taskId) && state.server?.id === state.id;
    if (shape || mask) {
      parents.push({ key, taskId: info.taskId, id: state.id, targetId: info.target.id });
    }
  }
  return parents;
}

/**
 * Whether the panel renders a region task as a field: drawing a shape or a mask on a shape is not
 * offered (a region-level geometry or labelmap task is left out).
 */
export function isRegionField(task: Task, registry: PluginRegistry): boolean {
  const type = registry.annotationType(task.type);
  return type !== undefined && !type.shape && !holdsFiles(type);
}

/**
 * Whether a type's answer is a file (a mask, attached files) rather than a value a form control
 * holds. Not every type that references assets: a free-text answer may list its dictation
 * recordings (WP-92) and is still typed in a field.
 */
export function holdsFiles(type: { readonly id: string; readonly labelmap?: unknown }): boolean {
  return type.labelmap !== undefined || type.id.startsWith("ygg.attachment.");
}

/** The reader's current answers in `slots`, for show-if conditions on any target. */
export function slotAnswers(
  manifest: Manifest | undefined,
  registry: PluginRegistry,
  slots: ReadonlyMap<string, SlotState>,
): AnswerLookup {
  const types = new Map(
    (manifest?.tasks ?? []).map((task) => [task.id, registry.annotationType(task.type)]),
  );
  return (id, target): ConditionValue | undefined => {
    const type = types.get(id);
    const value = slots.get(slotKey(id, target.id))?.value;
    if (!type?.conditionValue || value === undefined) return undefined;
    const body = type.body.validate(value);
    return body.ok ? type.conditionValue(body.value) : undefined;
  };
}

/** The region answers' context: the open item's path, down to the parent annotation. */
export const regionContext = (context: FieldContext, parentId: string): FieldContext => ({
  ...context,
  path: { ...context.path, annotation: parentId },
});

/** The region tasks of `parentId`, resolved against its answers (shown, required, problems). */
export function regionFields(
  tasks: readonly Task[],
  slots: ReadonlyMap<string, SlotState>,
  parentId: string,
  registry: PluginRegistry,
  context: FieldContext,
): ResolvedField[] {
  const values = Object.fromEntries(
    tasks.map((task) => [task.id, slots.get(slotKey(task.id, parentId))?.value]),
  );
  return resolveFields(tasks, values, registry, regionContext(context, parentId));
}

/** A shown region task a parent still needs before its section can be submitted. */
export interface MissingRegion {
  readonly parent: RegionParent;
  readonly task: Task;
}

/**
 * The required region tasks, shown and unanswered, of each of `parents`; `tasksOf` gives the
 * region tasks (rendered as fields) of a geometry or labelmap task.
 */
export function missingRegions(
  tasksOf: (taskId: string) => readonly Task[],
  registry: PluginRegistry,
  slots: ReadonlyMap<string, SlotState>,
  parents: readonly RegionParent[],
  context: FieldContext,
): MissingRegion[] {
  return parents.flatMap((parent) => {
    const tasks = tasksOf(parent.taskId);
    if (tasks.length === 0) return [];
    return regionFields(tasks, slots, parent.id, registry, context)
      .filter(({ visible, problem }) => visible && problem?.code === "required")
      .map(({ field }) => ({ parent, task: field as Task }));
  });
}
