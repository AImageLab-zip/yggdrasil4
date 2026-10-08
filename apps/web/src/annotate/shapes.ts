/**
 * The workspace's shapes (spec §6, §12): geometry annotations as the viewers' `ShapeLayer` sees
 * them, and the drawing tool the reader armed in the task panel. The reader's own shapes are
 * slots of the annotation session (autosaved like every answer); others' are read from the
 * patient's annotations, shown in review mode. Adding, moving and deleting go on the undo stack.
 */
import { uuidv7 } from "@yggdrasil/crypto";
import type {
  AnnotationTypePlugin,
  PluginRegistry,
  ShapeLabel,
  TargetPath,
} from "@yggdrasil/plugin-api";
import type { AnnotationPayload, Manifest, Name, Selector, Target, Task } from "@yggdrasil/specs";
import type {
  DrawingTool,
  Shape,
  ShapeLayer,
  ShapeSketch,
  UndoStack,
} from "@yggdrasil/viewer-shell";
import { useMemo, useState, useSyncExternalStore } from "react";
import { defineMessage, useIntl } from "react-intl";
import type { OpenedAnnotation } from "./api.ts";
import { isRegionField, missingRegions, regionParents, slotAnswers } from "./regions.ts";
import { type AnnotationSession, editable, type SlotState } from "./session.ts";
import { newShapeInfo, regionTasksOf } from "./tasks.ts";

const addMessage = defineMessage<{ label: string }>({
  id: "shapes.undo.add",
  defaultMessage: "Draw {label}",
});
const changeMessage = defineMessage<{ label: string }>({
  id: "shapes.undo.change",
  defaultMessage: "Edit {label}",
});
const removeMessage = defineMessage<{ label: string }>({
  id: "shapes.undo.remove",
  defaultMessage: "Delete {label}",
});

/** The tool the reader armed: a geometry task and one of its labels. */
export interface ArmedTool {
  readonly taskId: string;
  readonly labelId: string;
}

/** A geometry task's type, resolved: its shape tool and checked config. */
export interface ShapeTask {
  readonly task: Task;
  readonly type: AnnotationTypePlugin & {
    readonly shape: NonNullable<AnnotationTypePlugin["shape"]>;
  };
  readonly labels: readonly ShapeLabel[];
}

/** The geometry tasks of a manifest, by ID, with their labels. */
export function shapeTasks(
  manifest: Manifest | undefined,
  registry: PluginRegistry,
): ReadonlyMap<string, ShapeTask> {
  const tasks = new Map<string, ShapeTask>();
  for (const task of manifest?.tasks ?? []) {
    const type = registry.annotationType(task.type);
    if (!type?.shape) continue;
    const config = type.config.validate(task.config ?? {});
    tasks.set(task.id, {
      task,
      type: type as ShapeTask["type"],
      labels: config.ok ? type.shape.labels(config.value) : [],
    });
  }
  return tasks;
}

/** The selector of a shape slot's value, if it is a payload with one. */
export function selectorOf(value: unknown): Selector | undefined {
  const selector = (value as AnnotationPayload | undefined)?.selector;
  return selector?.geometry ? selector : undefined;
}

/** The label ID of a shape slot's value. */
export function labelOf(entry: ShapeTask, value: unknown): string | undefined {
  const body = (value as AnnotationPayload | undefined)?.body;
  return body ? entry.type.shape.label(body as never) : undefined;
}

export interface WorkspaceShapes {
  readonly layer: ShapeLayer;
  readonly tool: ArmedTool | null;
  readonly tasks: ReadonlyMap<string, ShapeTask>;
  arm(taskId: string, labelId?: string): void;
  disarm(): void;
  /** Deletes a shape of the reader's, on the undo stack. */
  remove(key: string): void;
  select(key: string | null): void;
  /** The reader's shapes (slot keys) still missing a required region-level answer (WP-55). */
  readonly pending: ReadonlySet<string>;
}

export interface ShapesOptions {
  readonly session: AnnotationSession;
  readonly manifest: Manifest | undefined;
  readonly registry: PluginRegistry;
  /** The patient's annotations, opened. */
  readonly annotations: readonly OpenedAnnotation[] | undefined;
  readonly userId: string;
  /** Review mode shows others' submitted shapes; annotate mode only the reader's. */
  readonly review: boolean;
  readonly canWrite: boolean;
  /** The open series: the only one shapes are drawn on. */
  readonly seriesId: string | undefined;
  /** The image of the open series the task panel shows. */
  readonly image: string | undefined;
  readonly onImage: (seriesId: string, assetId: string) => void;
  readonly undo: UndoStack;
  /** The open item's path, for the show-if conditions of region-level tasks. */
  readonly path?: TargetPath;
}

export function useWorkspaceShapes({
  session,
  manifest,
  registry,
  annotations,
  userId,
  review,
  canWrite,
  seriesId,
  image,
  onImage,
  undo,
  path,
}: ShapesOptions): WorkspaceShapes {
  const intl = useIntl();
  const [tool, setTool] = useState<ArmedTool | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Undo commands follow a shape through deletions and redraws, which give it a new key.
  const [handles] = useState(() => new Map<string, { key: string }>());
  const slots = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getSnapshot(),
  );
  const kept = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getSketches(),
  );
  const tasks = useMemo(() => shapeTasks(manifest, registry), [manifest, registry]);
  const drawing = canWrite && !review;

  const name = (text: Name) => (typeof text === "string" ? text : "…");
  const labelInfo = (entry: ShapeTask, labelId: string | undefined) => {
    const label = entry.labels.find(({ id }) => id === labelId);
    return { color: label?.color ?? "#ffffff", name: label ? name(label.name) : (labelId ?? "") };
  };

  // Shapes whose required region tasks are not all answered: marked in the list and the viewer.
  const pending = useMemo((): ReadonlySet<string> => {
    if (!manifest?.tasks.some((task) => task.level === "region")) return new Set();
    const parents = regionParents(slots).filter((parent) => tasks.has(parent.taskId));
    const context = {
      items: manifest.tasks,
      path: path ?? {},
      answer: slotAnswers(manifest, registry, slots),
    };
    const tasksOf = (taskId: string) =>
      regionTasksOf(manifest, taskId).filter((task) => isRegionField(task, registry));
    return new Set(
      missingRegions(tasksOf, registry, slots, parents, context).map(({ parent }) => parent.key),
    );
  }, [manifest, registry, slots, tasks, path]);

  const shapes = useMemo((): Shape[] => {
    const list: Shape[] = [];
    const held = new Set<string>();
    for (const [key, state] of slots) {
      if (state.info.shape === undefined) continue;
      held.add(state.id);
      if (state.server) held.add(state.server.id);
      const entry = tasks.get(state.info.taskId);
      const selector = selectorOf(state.value);
      if (!entry || !selector) continue;
      const label = labelInfo(entry, labelOf(entry, state.value));
      list.push({
        key,
        taskId: entry.task.id,
        target: state.info.target as Target,
        selector,
        color: label.color,
        label: label.name,
        editable: drawing && editable(state),
        own: true,
        ...(drawing && pending.has(key) && { pending: true }),
      });
    }
    for (const opened of annotations ?? []) {
      const { row, payload } = opened;
      if (held.has(row.id) || row.deletedAt !== null) continue;
      const entry = tasks.get(row.task.split("@")[0] ?? "");
      const selector = selectorOf(payload);
      if (!entry || !selector) continue;
      const actor = row.provenance.actor;
      const own = actor.kind === "user" && actor.id === userId;
      // Others' drafts are theirs alone; their submitted work shows to reviewers.
      if (!own && (!review || row.status === "draft")) continue;
      const label = labelInfo(entry, labelOf(entry, payload));
      list.push({
        key: `saved|${row.id}`,
        taskId: entry.task.id,
        target: row.target as Target,
        selector,
        color: label.color,
        label: label.name,
        editable: false,
        own,
      });
    }
    return list;
  }, [slots, annotations, tasks, userId, review, drawing, pending]);

  // Shapes in progress, of tasks still in the manifest: shown wherever their target is, and
  // continued once their task's tool is armed again.
  const sketches = useMemo((): ShapeSketch[] => {
    const list: ShapeSketch[] = [];
    for (const sketch of kept.values()) {
      const entry = tasks.get(sketch.taskId);
      if (!entry || !drawing) continue;
      const label = labelInfo(entry, sketch.labelId);
      list.push({
        key: sketch.id,
        taskId: sketch.taskId,
        target: sketch.target as Target,
        geometry: sketch.geometry,
        points: sketch.points,
        color: label.color,
        label: label.name,
      });
    }
    return list;
  }, [kept, tasks, drawing]);
  /** The shape in progress of a task (one per task). */
  const sketchOf = (taskId: string) =>
    [...kept.values()].find((sketch) => sketch.taskId === taskId);

  const handleOf = (key: string) => {
    let handle = handles.get(key);
    if (!handle) {
      handle = { key };
      handles.set(key, handle);
    }
    return handle;
  };
  const stateOf = (handle: { key: string }): SlotState | undefined => session.get(handle.key);
  /**
   * Draws a shape again (undoing a deletion): a new annotation, under the same handle, with the
   * region answers the deleted one had.
   */
  const redraw = (
    handle: { key: string },
    info: SlotState["info"],
    value: unknown,
    regions: ReturnType<AnnotationSession["regionsOf"]> = [],
  ) => {
    if (!manifest) return;
    const entry = tasks.get(info.taskId);
    if (!entry) return;
    const id = uuidv7();
    const key = session.add(
      newShapeInfo(manifest, entry.task, info.target as Target, id),
      value as object,
    );
    session.adopt(id, regions);
    handles.delete(handle.key);
    handle.key = key;
    handles.set(key, handle);
  };
  const labelText = (state: SlotState | undefined) => {
    const entry = state && tasks.get(state.info.taskId);
    return entry ? labelInfo(entry, labelOf(entry, state.value)).name : "";
  };

  const remove = (key: string) => {
    const state = session.get(key);
    if (!state || state.value === undefined || !editable(state)) return;
    const { info, value } = state;
    const handle = handleOf(key);
    // The server deletes its region answers with it; undo draws both again.
    const regions = session.regionsOf(state.id);
    session.change(key, undefined);
    if (selected === key) setSelected(null);
    undo.push({
      label: intl.formatMessage(removeMessage, { label: labelText(state) }),
      undo: () => redraw(handle, info, value, regions),
      redo: () => {
        const now = stateOf(handle);
        if (now) session.change(handle.key, undefined);
      },
    });
  };

  const armedTool = useMemo((): DrawingTool | null => {
    const entry = tool && tasks.get(tool.taskId);
    if (!tool || !entry || !drawing) return null;
    const level = entry.task.level;
    if (level !== "series" && level !== "asset") return null;
    const label = labelInfo(entry, tool.labelId);
    return {
      taskId: tool.taskId,
      geometry: entry.type.shape.geometry,
      level,
      labelId: tool.labelId,
      color: label.color,
      label: label.name,
    };
  }, [tool, tasks, drawing]);

  const layer: ShapeLayer = {
    shapes,
    tool: armedTool,
    series: drawing ? (seriesId ?? null) : null,
    selected,
    select: setSelected,
    sketches,
    sketch: (target, geometry, points) => {
      if (!tool || !tasks.has(tool.taskId)) return;
      const current = sketchOf(tool.taskId);
      if (points === null || points.length === 0) {
        if (current) session.dropSketch(current.id);
        return;
      }
      // A new shape of the task elsewhere replaces the one left there.
      const same = current && current.target.id === target.id && current.geometry === geometry;
      if (current && !same) session.dropSketch(current.id);
      session.sketch({
        id: same ? current.id : uuidv7(),
        taskId: tool.taskId,
        target,
        labelId: tool.labelId,
        geometry,
        points,
      });
    },
    add: (target, selector) => {
      const entry = tool && tasks.get(tool.taskId);
      if (!manifest || !entry || !tool) return;
      const payload = { body: entry.type.shape.body(tool.labelId), selector };
      // Finishing the shape in progress: the shape takes its annotation ID (and device draft).
      const current = sketchOf(tool.taskId);
      const id = current && current.target.id === target.id ? current.id : uuidv7();
      if (current && current.id !== id) session.dropSketch(current.id);
      const key = session.add(newShapeInfo(manifest, entry.task, target, id), payload);
      const handle = handleOf(key);
      setSelected(key);
      // Region answers given meanwhile go and come back with the shape.
      let regions: ReturnType<AnnotationSession["regionsOf"]> = [];
      undo.push({
        label: intl.formatMessage(addMessage, { label: labelInfo(entry, tool.labelId).name }),
        undo: () => {
          const now = stateOf(handle);
          if (!now) return;
          regions = session.regionsOf(now.id);
          session.change(handle.key, undefined);
        },
        redo: () =>
          redraw(handle, newShapeInfo(manifest, entry.task, target, key), payload, regions),
      });
    },
    change: (key, selector) => {
      const state = session.get(key);
      if (!state || state.value === undefined || !editable(state)) return;
      const before = state.value;
      const after = { ...(before as object), selector };
      const handle = handleOf(key);
      session.change(key, after);
      undo.push({
        label: intl.formatMessage(changeMessage, { label: labelText(state) }),
        undo: () => session.change(handle.key, before),
        redo: () => session.change(handle.key, after),
      });
    },
    remove,
    disarm: () => setTool(null),
    image,
    onImage,
  };

  return {
    layer,
    tool: armedTool ? tool : null,
    tasks,
    arm: (taskId, labelId) => {
      const entry = tasks.get(taskId);
      const label = labelId ?? (tool?.taskId === taskId ? tool.labelId : entry?.labels[0]?.id);
      if (entry && label) setTool({ taskId, labelId: label });
    },
    disarm: () => setTool(null),
    remove,
    select: setSelected,
    pending,
  };
}
