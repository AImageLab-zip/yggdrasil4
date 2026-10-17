/**
 * The workspace's task panel (spec §12): generated from the manifest for the open item, it shows
 * the tasks of each level on the item's path with the reader's answers, which autosave (device
 * first, then server) and are submitted per target. Reviewers switch to review mode to accept or
 * reject others' work. "Next item" walks the reader's queue; progress bars show each task's
 * completion. Digits pick the options of the active task.
 */
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AnnotationServices,
  AnnotationServicesContext,
  type MediaServices,
  type PluginRegistry,
  type ShapeKind,
  type SignalServices,
  type StoredFile,
  shapeKind,
} from "@yggdrasil/plugin-api";
import type { Manifest, Name, Task } from "@yggdrasil/specs";
import {
  Button,
  EmptyState,
  ProgressBar,
  Select,
  SelectItem,
  ToggleButton,
  ToggleButtonGroup,
} from "@yggdrasil/ui";
import { isTransient } from "@yggdrasil/upload/retry";
import { useShortcut, useUndo } from "@yggdrasil/viewer-shell";
import { ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { seriesAssetsQuery } from "../data/assets.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import type { FieldContext } from "../fields/check.ts";
import { ProcessorNamesProvider } from "../processors/names.tsx";
import { type Project, projectKeysQuery } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import type { AssetParent } from "../upload/sealing.ts";
import { AnnotateSection } from "./AnnotateSection.tsx";
import {
  type NextItem,
  nextItem,
  type OpenedAnnotation,
  patientAnnotationsQuery,
  progressQuery,
  type TaskProgress,
} from "./api.ts";
import { serverAnnotation } from "./backend.ts";
import { DeviceDraftsNotice } from "./DeviceDraftsNotice.tsx";
import { HOLE_KEY, INTERPOLATE_KEY, MODE_KEYS, NEXT_KEY, TOOL_KEYS, TOOL_KINDS } from "./keys.ts";
import { BRUSH_SIZES, labelmapSelector, type WorkspaceLabelmaps } from "./labelmaps.ts";
import { annotatedFrame } from "./player.ts";
import { ReviewSection } from "./ReviewSection.tsx";
import { attachFile, downloadFile, linkableAnnotations } from "./references.ts";
import { isRegionField, regionParents, slotAnswers } from "./regions.ts";
import type { ReviewDrafts, Verdict } from "./reviews.ts";
import {
  type AnnotationSession,
  decodeEntry,
  editable,
  frameKey,
  keyOfSlot,
  type LocalDraft,
  type ServerAnnotation,
  type Sketch,
  shapeKey,
  slotKey,
} from "./session.ts";
import type { WorkspaceShapes } from "./shapes.ts";
import type { DraftSync } from "./sync.ts";
import {
  type FrameRef,
  frameSlotsOf,
  hasAssetTasks,
  keyOf,
  type OpenItem,
  pathOf,
  type RegionParent,
  regionSlotsOf,
  type Section,
  type SectionLevel,
  type ShapeRef,
  sectionsOf,
  shapeSlotsOf,
  slotsOf,
} from "./tasks.ts";
import { problemEntry, UnsavedDrafts, type UnsavedEntry } from "./UnsavedDrafts.tsx";

const messages = defineMessages({
  offline: {
    id: "tasks.offline",
    defaultMessage:
      "Offline: answers saved earlier on this item are not shown. What you answer is kept on this device and saved when the connection is back.",
  },
  tasks: { id: "tasks.title", defaultMessage: "Tasks" },
  mode: { id: "tasks.mode", defaultMessage: "Mode" },
  annotate: { id: "tasks.annotate", defaultMessage: "Annotate" },
  review: { id: "tasks.review", defaultMessage: "Review" },
  opinions: { id: "tasks.opinions", defaultMessage: "Opinions" },
  next: { id: "tasks.next", defaultMessage: "Next item" },
  queueEmpty: { id: "tasks.queueEmpty", defaultMessage: "Nothing left in your queue." },
  queueEmptyNext: {
    id: "tasks.queueEmptyNext",
    defaultMessage: "Every item has your answers. Pick one in the worklist to change them.",
  },
  noTasks: { id: "tasks.noTasks", defaultMessage: "No tasks for this item." },
  noTasksNext: {
    id: "tasks.noTasksNext",
    defaultMessage:
      "Tasks belong to a level and a modality: open a patient, a study or a series of another modality.",
  },
  noManifest: { id: "tasks.noManifest", defaultMessage: "The project has no published manifest." },
  loading: { id: "tasks.loading", defaultMessage: "Decrypting the annotations…" },
  patient: { id: "tasks.level.patient", defaultMessage: "Patient" },
  study: { id: "tasks.level.study", defaultMessage: "Study" },
  series: { id: "tasks.level.series", defaultMessage: "Series" },
  image: { id: "tasks.image", defaultMessage: "Image" },
  chooseImage: {
    id: "tasks.chooseImage",
    defaultMessage: "Choose an image to answer its tasks.",
  },
  progress: { id: "tasks.progress", defaultMessage: "Progress" },
  shortcutGroup: { id: "tasks.shortcutGroup", defaultMessage: "Tasks" },
  encrypted: { id: "tasks.encrypted", defaultMessage: "Encrypted" },
  drawingGroup: { id: "tasks.drawingGroup", defaultMessage: "Drawing" },
  segmentationGroup: { id: "tasks.segmentationGroup", defaultMessage: "Segmentation" },
  interpolate: { id: "tasks.interpolate", defaultMessage: "Interpolate slices" },
  smaller: { id: "tasks.brushSmaller", defaultMessage: "Smaller brush" },
  larger: { id: "tasks.brushLarger", defaultMessage: "Larger brush" },
});

const modeMessages = defineMessages({
  brush: { id: "tasks.mode.brush", defaultMessage: "Paint brush" },
  threshold: { id: "tasks.mode.threshold", defaultMessage: "Threshold brush" },
  eraser: { id: "tasks.mode.eraser", defaultMessage: "Eraser" },
  grow: { id: "tasks.mode.grow", defaultMessage: "Region grow" },
});

const toolMessages = defineMessages({
  point: { id: "tasks.tool.point", defaultMessage: "Point tool" },
  box: { id: "tasks.tool.box", defaultMessage: "Box tool" },
  polygon: { id: "tasks.tool.polygon", defaultMessage: "Polygon tool" },
  line: { id: "tasks.tool.line", defaultMessage: "Line tool" },
  polyline: { id: "tasks.tool.polyline", defaultMessage: "Polyline tool" },
  angle: { id: "tasks.tool.angle", defaultMessage: "Angle tool" },
  cobb: { id: "tasks.tool.cobb", defaultMessage: "Cobb angle tool" },
  bidirectional: { id: "tasks.tool.bidirectional", defaultMessage: "Bidirectional tool" },
  ellipse: { id: "tasks.tool.ellipse", defaultMessage: "Ellipse tool" },
  freehand: { id: "tasks.tool.freehand", defaultMessage: "Freehand tool" },
  probe: { id: "tasks.tool.probe", defaultMessage: "Probe tool" },
  "oriented-box": { id: "tasks.tool.orientedBox", defaultMessage: "Oriented box tool" },
  "mesh-region": { id: "tasks.tool.meshRegion", defaultMessage: "Mesh region brush" },
  hole: { id: "tasks.tool.hole", defaultMessage: "Cut a hole in the selected polygon" },
});

/** The keys that arm each drawing tool (spec §12: keyboard shortcuts for every tool). */
const labelShortcut = defineMessage<{ n: number; task: string }>({
  id: "tasks.labelShortcut",
  defaultMessage: "Label {n} of {task}",
});

const imageLabel = defineMessage<{ n: number; total: number }>({
  id: "tasks.imageOf",
  defaultMessage: "Image {n} of {total}",
});
const optionShortcut = defineMessage<{ n: number; task: string }>({
  id: "tasks.optionShortcut",
  defaultMessage: "Option {n} of {task}",
});
const progressValue = defineMessage<{ done: number; total: number }>({
  id: "tasks.progressValue",
  defaultMessage: "{done} of {total}",
});
const progressMine = defineMessage<{ count: number }>({
  id: "tasks.progressMine",
  defaultMessage: "{count, plural, one {# by you} other {# by you}}",
});
const annotatedCount = defineMessage<{ count: number }>({
  id: "tasks.annotatedCount",
  defaultMessage: "{count, plural, one {# annotation} other {# annotations}}",
});

export type PanelMode = "annotate" | "review";

/** Number keys reach ten options: 1–9, then 0. */
const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"] as const;

export interface TaskPanelProps {
  project: Project;
  userId: string;
  /** The published manifest, names opened; undefined while loading or before publishing. */
  manifest: Manifest | undefined;
  registry: PluginRegistry;
  item: OpenItem;
  /** What the panel shows above the tasks: the open item. */
  summary: ReactNode;
  session: AnnotationSession;
  /** The background sync of device drafts, and what it could not send. */
  sync: DraftSync;
  /** The reviewer's verdict drafts. */
  reviews: ReviewDrafts;
  mode: PanelMode;
  onModeChange: (mode: PanelMode) => void;
  /** Opens an item of the queue. */
  onOpen: (item: NextItem) => void;
  /** Opens a patient, study or series by ID (an unsaved draft's item). */
  onOpenItem: (id: string) => void;
  /** The `after` of the queue item on screen, so "Next item" skips it. */
  queueAfter: string | undefined;
  onAsset: (assetId: string) => void;
  /** Geometry tasks, the drawing tool and the reader's shapes (shared with the viewers). */
  shapes: WorkspaceShapes;
  /** Labelmap tasks, the brush and the reader's masks (shared with the viewers). */
  labelmaps: WorkspaceLabelmaps;
  /** The open series' video player, for temporal tasks (WP-87). */
  media?: MediaServices;
  /** The open series' waveform viewer, for signal tasks (WP-91). */
  signal?: SignalServices;
}

/** Reads a manifest name: opened text, or a placeholder for text this member cannot open. */
function nameOf(name: Name, placeholder: string): string {
  return typeof name === "string" ? name : placeholder;
}

/**
 * Drafts kept on this device for the project, decoded: answers and shapes, and shapes in
 * progress. A draft that does not open is left to the background sync, which lists it.
 */
const deviceDraftsQuery = (projectId: string, patientId: string) => ({
  queryKey: [...KEYED, projectId, "annotation-drafts", patientId],
  queryFn: async ({
    client,
  }: {
    client: QueryClient;
  }): Promise<{ answers: LocalDraft[]; sketches: Sketch[] }> => {
    await client.ensureQueryData(projectKeysQuery(projectId));
    const opened = await keyWorker().loadAnnotationDrafts(projectId);
    const answers: LocalDraft[] = [];
    const sketches: Sketch[] = [];
    for (const entry of opened) {
      if (!("text" in entry)) continue;
      const decoded = decodeEntry(entry.annotationId, entry.text);
      if (decoded?.kind === "answer") answers.push(decoded.draft);
      else if (decoded?.kind === "sketch") sketches.push(decoded.sketch);
    }
    return { answers, sketches };
  },
  staleTime: 0,
  gcTime: 0,
  // The device's own store: read offline too, so an item can be answered without a network.
  networkMode: "always" as const,
});

/** Digit `digit` picks an option of the active task while it is mounted. */
function DigitShortcut({ digit, label, run }: { digit: string; label: string; run: () => void }) {
  const intl = useIntl();
  useShortcut({
    id: `tasks.option-${digit}`,
    keys: digit,
    label,
    group: intl.formatMessage(messages.shortcutGroup),
    run,
  });
  return null;
}

function ProgressList({
  progress,
  tasks,
  placeholder,
}: {
  progress: readonly TaskProgress[];
  tasks: ReadonlyMap<string, Task>;
  placeholder: string;
}) {
  const intl = useIntl();
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3" data-guide="task-progress">
      <h3 className="text-sm font-semibold">
        <FormattedMessage {...messages.progress} />
      </h3>
      {progress.map((entry) => {
        const task = tasks.get(entry.task);
        const name = task ? nameOf(task.name, placeholder) : entry.task;
        const mine = entry.mine.submitted + entry.mine.accepted + entry.mine.draft;
        // Show-if tasks apply to the targets whose answers say so, which only clients can read:
        // their count of targets is no denominator.
        if (entry.targets === null || task?.showIf) {
          const count = Object.values(entry.byStatus).reduce((a, b) => a + b, 0);
          return (
            <p key={entry.task} className="text-xs" data-guide={`progress-${entry.task}`}>
              <span className="font-medium">{name}</span>{" "}
              <span className="text-fg-muted">{intl.formatMessage(annotatedCount, { count })}</span>
            </p>
          );
        }
        return (
          <div
            key={entry.task}
            className="flex flex-col gap-0.5"
            data-guide={`progress-${entry.task}`}
          >
            <ProgressBar
              label={name}
              showValue
              value={entry.completed}
              maxValue={Math.max(entry.targets, 1)}
              valueLabel={intl.formatMessage(progressValue, {
                done: entry.completed,
                total: entry.targets,
              })}
            />
            <span className="text-xs text-fg-muted">
              {intl.formatMessage(progressMine, { count: mine })}
            </span>
          </div>
        );
      })}
    </section>
  );
}

export function TaskPanel({
  project,
  userId,
  manifest,
  registry,
  item: opened,
  summary,
  session,
  sync,
  reviews,
  mode,
  onModeChange,
  onOpen,
  onOpenItem,
  queueAfter,
  onAsset,
  shapes,
  labelmaps,
  media,
  signal,
}: TaskPanelProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const placeholder = intl.formatMessage(messages.encrypted);
  const permissions = project.membership?.permissions ?? [];
  const writable = project.status === "active";
  const canWrite = writable && permissions.includes("annotations.write");
  const canReview = writable && permissions.includes("annotations.review");
  // Members who do not review see the readers' opinions of a task with several readers (WP-81):
  // an annotator those of the items they submitted, a viewer all (the server decides).
  const seesOpinions = (manifest?.tasks ?? []).some((task) => (task.readers ?? 1) > 1);
  // How answers become submitted (spec §6): automatically unless the manifest asks for Submit.
  const submission = manifest?.settings?.submission === "explicit" ? "explicit" : "auto";
  useEffect(() => session.setSubmission(submission), [session, submission]);
  const patientId = opened.patient?.id;
  const series = opened.series;
  const assets = useQuery({
    ...seriesAssetsQuery(project.id, series?.id ?? ""),
    enabled:
      series !== undefined && manifest !== undefined && hasAssetTasks(manifest, series.modality),
  });
  const assetList = assets.data?.assets ?? [];
  // A series of one image answers its asset-level tasks on that image.
  const only = assetList.length === 1 ? assetList[0]?.row.id : undefined;
  const item = useMemo(
    (): OpenItem => ({ ...opened, assetId: opened.assetId ?? only }),
    [opened, only],
  );

  const slots = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getSnapshot(),
  );
  const shapeTasks = shapes.tasks;
  const maskTasks = labelmaps.tasks;
  // Region-level tasks (WP-55): the reader's shapes and saved masks on the item's targets have
  // their slots; the selected shape and the masks show them in their section.
  const regionTasks = useMemo(() => {
    const byParent = new Map<string, Task[]>();
    for (const task of manifest?.tasks ?? []) {
      if (task.level !== "region" || !task.regionOf || !isRegionField(task, registry)) continue;
      byParent.set(task.regionOf, [...(byParent.get(task.regionOf) ?? []), task]);
    }
    return byParent;
  }, [manifest, registry]);
  const targetIds = useMemo(
    () => new Set(manifest ? sectionsOf(manifest, item).map((section) => section.target.id) : []),
    [manifest, item],
  );
  const parentList = regionParents(slots, (taskId) => maskTasks.has(taskId)).filter(
    (parent) => targetIds.has(parent.targetId) && regionTasks.has(parent.taskId),
  );
  const parentsKey = parentList.map((p) => `${p.key}>${p.id}`).join(",");
  const parents = useMemo((): RegionParent[] => parentList, [parentsKey]);
  const selectedShape = shapes.layer.selected;
  const shown = useMemo(
    () => parents.filter((parent) => parent.key === selectedShape || maskTasks.has(parent.taskId)),
    [parents, selectedShape, maskTasks],
  );
  // A video's frames' masks (WP-87): each such task's slot on screen is the annotated frame the
  // player is on. Read as text, so playing a video re-renders the panel only when it changes.
  const framedTasks = useMemo(
    () => [...maskTasks.values()].filter((entry) => entry.framed).map((entry) => entry.task),
    [maskTasks],
  );
  const subscribeMedia = useMemo(
    () => (listener: () => void) => media?.subscribe(listener) ?? (() => {}),
    [media],
  );
  const framesText = useSyncExternalStore(subscribeMedia, () => {
    const position = media?.position() ?? null;
    return framedTasks
      .map((task) => `${task.id}=${annotatedFrame(position, task.frameRate) ?? ""}`)
      .join(";");
  });
  const sections = useMemo((): Section[] => {
    if (!manifest) return [];
    const frames = new Map<string, number | null>();
    for (const pair of framesText ? framesText.split(";") : []) {
      const [taskId = "", frame = ""] = pair.split("=");
      frames.set(taskId, frame === "" ? null : Number(frame));
    }
    return sectionsOf(manifest, item, shown).map((section) =>
      section.level === "asset" && frames.size > 0 ? { ...section, frames } : section,
    );
  }, [manifest, item, shown, framesText]);
  const regionTasksFor = useMemo(
    () =>
      (taskId: string): readonly Task[] =>
        regionTasks.get(taskId) ?? [],
    [regionTasks],
  );
  const annotations = useQuery({
    ...patientAnnotationsQuery(project.id, patientId ?? ""),
    enabled: patientId !== undefined,
  });
  const drafts = useQuery({
    ...deviceDraftsQuery(project.id, patientId ?? ""),
    enabled: patientId !== undefined && canWrite,
  });
  const progress = useQuery(progressQuery(project.id));
  const members = useQuery({
    ...membersQuery(project.id),
    enabled: mode === "review" && permissions.includes("usage.read"),
  });

  // The reader's own annotations, by slot and by ID; shapes and a video's frames' masks have a
  // slot each.
  const mine = useMemo(() => {
    const bySlot = new Map<string, ServerAnnotation>();
    const byId = new Map<string, OpenedAnnotation>();
    const shapeRefs: ShapeRef[] = [];
    const frameRefs: FrameRef[] = [];
    for (const opened of annotations.data ?? []) {
      const actor = opened.row.provenance.actor;
      // A consensus a reviewer wrote is no reading of theirs (WP-81).
      if (actor.kind !== "user" || actor.id !== userId || opened.row.consensus) continue;
      const taskId = opened.row.task.split("@")[0] ?? "";
      const targetId = opened.row.target.id;
      if (shapeTasks.has(taskId)) {
        bySlot.set(shapeKey(taskId, targetId, opened.row.id), serverAnnotation(opened, true));
        shapeRefs.push({ taskId, targetId, id: opened.row.id });
      } else if (typeof opened.row.frame === "number") {
        const frame = opened.row.frame;
        bySlot.set(frameKey(taskId, targetId, frame), serverAnnotation(opened));
        frameRefs.push({ taskId, targetId, frame });
      } else {
        bySlot.set(slotKey(taskId, targetId), serverAnnotation(opened));
      }
      byId.set(opened.row.id, opened);
    }
    return { bySlot, byId, shapeRefs, frameRefs };
  }, [annotations.data, userId, shapeTasks]);
  // Masks of video frames kept on this device only (strokes, or an answer not on the server yet).
  const maskVersion = useSyncExternalStore(labelmaps.store.subscribe, labelmaps.store.getVersion);
  const keptFrames = useMemo((): FrameRef[] => {
    const answers = (drafts.data?.answers ?? []).flatMap((draft) =>
      draft.frame === undefined
        ? []
        : [{ taskId: draft.taskId, targetId: draft.target.id, frame: draft.frame }],
    );
    return [...answers, ...labelmaps.store.keptFrames()];
  }, [drafts.data, labelmaps.store, maskVersion]);
  const slotInfos = useMemo(() => {
    if (!manifest) return [];
    const isShape = (task: Task) => shapeTasks.has(task.id);
    const selectorOf = (task: Task, frame?: number) =>
      maskTasks.has(task.id) ? labelmapSelector(task, frame) : undefined;
    return [
      ...slotsOf(manifest, sections, isShape, selectorOf),
      ...frameSlotsOf(manifest, sections, [...mine.frameRefs, ...keptFrames], selectorOf),
      ...shapeSlotsOf(manifest, sections, isShape, mine.shapeRefs, drafts.data?.answers ?? []),
      ...regionSlotsOf(manifest, parents, (task) => isRegionField(task, registry)),
    ];
  }, [manifest, sections, shapeTasks, maskTasks, mine, keptFrames, drafts.data, parents, registry]);

  // Offline, an item not opened before is answered from its device drafts alone (WP-106): the
  // list comes when the connection is back, and a reading saved meanwhile elsewhere meets the
  // reader's as a conflict at the first save.
  const unreachable =
    annotations.data === undefined &&
    ((annotations.isError && isTransient(annotations.error)) ||
      annotations.fetchStatus === "paused");
  const ready = (annotations.isSuccess || unreachable) && (drafts.isSuccess || !canWrite);
  useEffect(() => {
    if (!ready) return;
    session.load(slotInfos, mine.bySlot, drafts.data?.answers ?? []);
    session.restoreSketches(drafts.data?.sketches ?? []);
  }, [ready, session, slotInfos, mine, drafts.data]);

  // Show-if across levels: the reader's current answers anywhere on the path.
  const types = useMemo(
    () =>
      new Map((manifest?.tasks ?? []).map((task) => [task.id, registry.annotationType(task.type)])),
    [manifest, registry],
  );
  const context = useMemo(
    (): FieldContext => ({
      items: manifest?.tasks ?? [],
      path: pathOf(item),
      answer: slotAnswers(manifest, registry, slots),
    }),
    [registry, slots, manifest, item],
  );

  // The task number keys go to: the one last focused, else the first unanswered choice task.
  const [focused, setFocused] = useState<string | undefined>();
  const keyTasks = sections.flatMap((section) => [
    ...section.tasks
      .filter((task) => types.get(task.id)?.numberKeys)
      .map((task) => ({ key: keyOf(section, task), task })),
    // The shown region tasks too (the selected shape's).
    ...(section.regions ?? []).flatMap((region) =>
      regionTasksFor(region.parent.taskId)
        .filter((task) => types.get(task.id)?.numberKeys)
        .map((task) => ({ key: slotKey(task.id, region.parent.id), task })),
    ),
  ]);
  const usable = keyTasks.filter(({ key }) => {
    const state = slots.get(key);
    return state !== undefined && editable(state);
  });
  const active =
    usable.find(({ key }) => key === focused) ??
    usable.find(({ key }) => slots.get(key)?.value === undefined) ??
    usable[0];
  const activeKeys = active ? types.get(active.task.id)?.numberKeys : undefined;
  const activeConfig = active
    ? registry.annotationType(active.task.type)?.config.validate(active.task.config ?? {})
    : undefined;
  const drawing = canWrite && mode === "annotate";
  // Digits pick the labels of a geometry task while its tool is armed or its field has focus.
  const shapeTargets = sections.flatMap((section) =>
    section.tasks
      .filter((task) => shapeTasks.has(task.id))
      .map((task) => ({ key: keyOf(section, task), task })),
  );
  const activeShape = drawing
    ? (shapeTargets.find(({ task }) => task.id === shapes.tool?.taskId) ??
      shapeTargets.find(({ key }) => key === focused))
    : undefined;
  // Digits pick the labels of a labelmap task while its brush is armed or its field has focus.
  const maskTargets = sections.flatMap((section) =>
    section.tasks
      .filter((task) => maskTasks.has(task.id))
      .map((task) => ({ key: keyOf(section, task), task })),
  );
  const activeMask =
    drawing && !activeShape
      ? (maskTargets.find(({ task }) => task.id === labelmaps.tool?.taskId) ??
        maskTargets.find(({ key }) => key === focused))
      : undefined;
  const activeLabels = activeShape
    ? (shapeTasks.get(activeShape.task.id)?.labels ?? [])
    : activeMask
      ? (maskTasks.get(activeMask.task.id)?.labels ?? [])
      : [];
  const activeCount =
    activeShape || activeMask
      ? Math.min(activeLabels.length, DIGITS.length)
      : drawing && activeKeys && activeConfig?.ok
        ? activeKeys.count(activeConfig.value)
        : 0;

  // Undo: one command per change, consecutive changes of one field merged.
  const { stack } = useUndo();
  const last = useRef<{ key: string; at: number; command: { after: unknown } } | null>(null);
  const change = (key: string, task: Task, value: unknown, derivedFrom?: readonly string[]) => {
    const before = session.get(key)?.value;
    session.change(key, value, derivedFrom ? { derivedFrom } : {});
    const now = Date.now();
    const previous = last.current;
    if (previous && previous.key === key && now - previous.at < 1500) {
      previous.command.after = value;
      previous.at = now;
      return;
    }
    const command = { after: value };
    const label = nameOf(task.name, placeholder);
    stack.push({
      label,
      undo: () => {
        last.current = null;
        session.change(key, before);
      },
      redo: () => {
        last.current = null;
        session.change(key, command.after);
      },
    });
    last.current = { key, at: now, command };
  };

  const pick = (index: number) => {
    if (activeShape) {
      const label = activeLabels[index];
      if (label) shapes.arm(activeShape.task.id, label.id);
      return;
    }
    if (activeMask) {
      const label = activeLabels[index];
      if (label) labelmaps.arm(activeMask.task.id, label.id);
      return;
    }
    if (!active || !activeKeys || !activeConfig?.ok) return;
    const value = slots.get(active.key)?.value;
    change(active.key, active.task, activeKeys.pick(activeConfig.value, value as never, index));
  };
  const activeTask = activeShape?.task ?? activeMask?.task ?? active?.task;
  const activeName = activeTask ? nameOf(activeTask.name, placeholder) : "";

  // Tool keys arm a geometry task of their kind: the armed one, else the first on screen. Pressed
  // again, they put the tool down.
  const kindOf = (taskId: string) => {
    const shape = shapeTasks.get(taskId)?.type.shape;
    return shape ? shapeKind(shape) : undefined;
  };
  const toolTask = (kind: ShapeKind) => {
    const ofKind = shapeTargets.filter(({ task }) => kindOf(task.id) === kind);
    return ofKind.find(({ task }) => task.id === shapes.tool?.taskId) ?? ofKind[0];
  };
  const toolKeys = new Map<string, string>();
  for (const { task } of shapeTargets) {
    const kind = kindOf(task.id);
    if (kind && toolTask(kind)?.task.id === task.id) toolKeys.set(task.id, TOOL_KEYS[kind]);
  }
  const toolShortcut = (kind: ShapeKind) => {
    const target = drawing ? toolTask(kind) : undefined;
    if (!target) return null;
    return {
      id: `tasks.tool-${kind}`,
      keys: TOOL_KEYS[kind],
      label: intl.formatMessage(toolMessages[kind]),
      group: intl.formatMessage(messages.drawingGroup),
      run: () => {
        if (shapes.tool?.taskId === target.task.id) shapes.disarm();
        else {
          setFocused(target.key);
          shapes.arm(target.task.id);
        }
      },
    };
  };
  // One hook per kind, always in the same order.
  for (const kind of TOOL_KINDS) {
    useShortcut(toolShortcut(kind));
  }
  // Shift+G cuts a hole in the selected polygon of the reader's (again: puts the tool down).
  const holeTarget = (() => {
    const key = shapes.layer.selected;
    const shape = key ? shapes.layer.shapes.find((s) => s.key === key) : undefined;
    return drawing && shape?.editable && shape.selector.geometry?.type === "Polygon"
      ? shape.key
      : undefined;
  })();
  useShortcut(
    holeTarget
      ? {
          id: "tasks.tool-hole",
          keys: HOLE_KEY,
          label: intl.formatMessage(toolMessages.hole),
          group: intl.formatMessage(messages.drawingGroup),
          run: () => shapes.cutHole(holeTarget),
        }
      : null,
  );
  // The brush: B, T, E and L arm the labelmap task on screen (the armed one, else the first) in that
  // mode, and put it down when pressed again in the same mode; I interpolates, [ and ] resize.
  const brushTarget = drawing
    ? (maskTargets.find(({ task }) => task.id === labelmaps.tool?.taskId) ?? maskTargets[0])
    : undefined;
  const brushShortcut = (mode: keyof typeof MODE_KEYS) =>
    brushTarget
      ? {
          id: `tasks.brush-${mode}`,
          keys: MODE_KEYS[mode],
          label: intl.formatMessage(modeMessages[mode]),
          group: intl.formatMessage(messages.segmentationGroup),
          run: () => {
            if (labelmaps.tool && labelmaps.brush.mode === mode) labelmaps.disarm();
            else {
              setFocused(brushTarget.key);
              labelmaps.arm(brushTarget.task.id, undefined, mode);
            }
          },
        }
      : null;
  useShortcut(brushShortcut("brush"));
  useShortcut(brushShortcut("threshold"));
  useShortcut(brushShortcut("eraser"));
  useShortcut(brushShortcut("grow"));
  const segmentation = intl.formatMessage(messages.segmentationGroup);
  // Interpolation fills slices: volume masks only.
  const interpolates =
    labelmaps.tool !== null && maskTasks.get(labelmaps.tool.taskId)?.task.level === "series";
  useShortcut(
    interpolates
      ? {
          id: "tasks.interpolate",
          keys: INTERPOLATE_KEY,
          label: intl.formatMessage(messages.interpolate),
          group: segmentation,
          run: () => void labelmaps.interpolate(),
        }
      : null,
  );
  const resize = (factor: number) => () => {
    const { size } = labelmaps.brush;
    let next = Math.round(size * factor);
    if (next === size) next += factor > 1 ? 1 : -1;
    labelmaps.setBrush({ size: Math.min(BRUSH_SIZES.max, Math.max(BRUSH_SIZES.min, next)) });
  };
  useShortcut(
    labelmaps.tool
      ? {
          id: "tasks.brush-smaller",
          keys: "[",
          label: intl.formatMessage(messages.smaller),
          group: segmentation,
          run: resize(0.8),
        }
      : null,
  );
  useShortcut(
    labelmaps.tool
      ? {
          id: "tasks.brush-larger",
          keys: "]",
          label: intl.formatMessage(messages.larger),
          group: segmentation,
          run: resize(1.25),
        }
      : null,
  );
  const armedMask = labelmaps.tool?.taskId;
  const maskOnScreen = maskTargets.some(({ task }) => task.id === armedMask);
  useEffect(() => {
    if (armedMask !== undefined && (!maskOnScreen || !drawing)) labelmaps.disarm();
  }, [armedMask, maskOnScreen, drawing, labelmaps]);

  // A tool whose task left the screen is put down.
  const armedTask = shapes.tool?.taskId;
  const onScreen = shapeTargets.some(({ task }) => task.id === armedTask);
  useEffect(() => {
    if (armedTask !== undefined && !onScreen) shapes.disarm();
  }, [armedTask, onScreen, shapes]);

  // The queue.
  const [queue, setQueue] = useState<{ busy: boolean; empty: boolean; error?: string }>({
    busy: false,
    empty: false,
  });
  const next = async () => {
    setQueue({ busy: true, empty: false });
    try {
      void session.flush();
      const found = await nextItem(project.id, queueAfter);
      setQueue({ busy: false, empty: found === null });
      if (found) onOpen(found);
    } catch (error) {
      setQueue({ busy: false, empty: false, error: errorMessage(intl, error) });
    }
  };
  useShortcut(
    canWrite
      ? {
          id: "tasks.next",
          keys: NEXT_KEY,
          label: intl.formatMessage(messages.next),
          group: intl.formatMessage(messages.shortcutGroup),
          run: () => void next(),
        }
      : null,
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: progressQuery(project.id).queryKey });
    if (patientId) {
      void queryClient.invalidateQueries({
        queryKey: patientAnnotationsQuery(project.id, patientId).queryKey,
      });
    }
  };

  // A verdict is kept on the device first, then sent (retried while the server is unreachable).
  const verdict = async (opened: OpenedAnnotation, status: Verdict) => {
    const result = await reviews.confirm(opened.row.id, status, opened.row.revision);
    if (result === "sent") refresh();
    return result;
  };

  // Drafts kept on this device and not on the server, with why: never dropped unseen (WP-52).
  const syncState = useSyncExternalStore(sync.subscribe, sync.getSnapshot);
  useSyncExternalStore(reviews.subscribe, reviews.getSnapshot);
  const unsaved = useMemo((): UnsavedEntry[] => {
    if (!canWrite) return [];
    const onScreen = new Set(slotInfos.map(keyOfSlot));
    // An image or a region answer is not an item of the worklist.
    const openOf = (target: { kind: string; id: string }) =>
      target.kind === "asset" || target.kind === "annotation"
        ? undefined
        : () => onOpenItem(target.id);
    const entries: UnsavedEntry[] = syncState.problems
      // Masks of the series and the image on screen are the labelmap store's to restore.
      .filter(
        (problem) =>
          !(
            problem.kind === "mask" &&
            (problem.target.id === series?.id || problem.target.id === item.assetId)
          ),
      )
      .map((problem) =>
        problemEntry(
          problem,
          () => void sync.discard(problem),
          (target) => openOf(target)?.(),
        ),
      );
    for (const { annotationId, error } of reviews.unreadable) {
      entries.push({
        key: `review|${annotationId}`,
        reason: { kind: "unreadable", code: error },
        discard: () => void reviews.discardUnreadable(annotationId),
      });
    }
    for (const [key, state] of slots) {
      const here = onScreen.has(key);
      const { taskId, target } = state.info;
      if (state.stuck && state.error) {
        entries.push({
          key: `slot|${key}`,
          taskId,
          target,
          reason: { kind: "refused", code: state.error },
          text: JSON.stringify(state.value ?? null),
          discard: () => session.discard(key),
          ...(!here && { open: openOf(target) }),
        });
      } else if (state.conflict && !here) {
        entries.push({
          key: `slot|${key}`,
          taskId,
          target,
          reason: { kind: "conflict" },
          open: openOf(target),
        });
      }
    }
    return entries;
  }, [
    canWrite,
    slotInfos,
    syncState,
    reviews.unreadable,
    slots,
    series?.id,
    item.assetId,
    sync,
    session,
    onOpenItem,
    reviews,
  ]);

  const levelName: Record<SectionLevel, string> = {
    patient: intl.formatMessage(messages.patient),
    study: intl.formatMessage(messages.study),
    series: intl.formatMessage(messages.series),
    asset: intl.formatMessage(messages.image),
  };
  const assetIndex = assetList.findIndex(({ row }) => row.id === item.assetId);
  const heading = (section: Section): ReactNode => {
    if (section.level === "patient")
      return `${levelName.patient} ${item.patient?.meta.pseudonym ?? ""}`;
    if (section.level === "study") {
      const meta = item.study?.meta;
      return [levelName.study, meta?.label ?? meta?.timepoint, meta?.date]
        .filter(Boolean)
        .join(" · ");
    }
    if (section.level === "series") {
      return [levelName.series, item.series?.meta.description].filter(Boolean).join(" · ");
    }
    return assetIndex >= 0
      ? intl.formatMessage(imageLabel, { n: assetIndex + 1, total: assetList.length })
      : levelName.asset;
  };

  // Authors without an email get a number, in the order they appear.
  const emails = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId, member.email])),
    [members.data],
  );
  const readers = useMemo(() => {
    const numbers = new Map<string, number>();
    for (const { row } of annotations.data ?? []) {
      const actor = row.provenance.actor;
      if (
        actor.kind === "user" &&
        actor.id !== userId &&
        !row.consensus &&
        !numbers.has(actor.id)
      ) {
        numbers.set(actor.id, numbers.size + 1);
      }
    }
    return numbers;
  }, [annotations.data, userId]);

  const tasksById = useMemo(
    () => new Map((manifest?.tasks ?? []).map((task) => [task.id, task])),
    [manifest],
  );

  // Relations and attachments (WP-84): the patient's annotations a link may join, named as the
  // worklist names their study and series, and files stored under the section's target.
  const index = useQuery(projectIndexQuery(project.id));
  const linkable = useMemo(
    () =>
      linkableAnnotations(intl, annotations.data ?? [], manifest, registry, index.data, (name) =>
        nameOf(name, placeholder),
      ),
    [intl, annotations.data, manifest, registry, index.data, placeholder],
  );
  const services = useMemo(
    (): AnnotationServices => ({
      linkable,
      download: (file: StoredFile) => downloadFile(project.id, file),
      ...(media && { media }),
      ...(signal && { signal }),
    }),
    [linkable, project.id, media, signal],
  );
  const seriesId = item.series?.id;
  /** Where files stored on a section's target are filed (attachments, recordings). */
  const parentFor = (section: Section): AssetParent | undefined => {
    if (!canWrite) return undefined;
    const { id } = section.target;
    return section.level === "patient"
      ? { patientId: id }
      : section.level === "study"
        ? { studyId: id }
        : section.level === "series"
          ? { seriesId: id }
          : seriesId !== undefined
            ? { seriesId }
            : undefined;
  };
  const attachFor = (section: Section): ((file: File) => Promise<StoredFile>) | undefined => {
    const parent = parentFor(section);
    return parent && ((file: File) => attachFile(queryClient, project.id, parent, file));
  };
  // Links join annotations made elsewhere on the patient: list them afresh on each item.
  const relates = (manifest?.tasks ?? []).some((task) => task.type.startsWith("ygg.relation."));
  const itemKey = [patientId, item.study?.id, seriesId].join("/");
  useEffect(() => {
    if (!relates || !patientId) return;
    void queryClient.invalidateQueries({
      queryKey: patientAnnotationsQuery(project.id, patientId).queryKey,
    });
  }, [relates, itemKey]);
  const imagePicker =
    series && manifest && hasAssetTasks(manifest, series.modality) && assetList.length > 0 ? (
      <Select
        label={intl.formatMessage(messages.image)}
        selectedKey={item.assetId ?? null}
        onSelectionChange={(key) => key !== null && onAsset(String(key))}
        placeholder={intl.formatMessage(messages.chooseImage)}
        data-guide="task-image"
      >
        {assetList.map(({ row }, n) => (
          <SelectItem key={row.id} id={row.id}>
            {intl.formatMessage(imageLabel, { n: n + 1, total: assetList.length })}
          </SelectItem>
        ))}
      </Select>
    ) : null;
  const assetSection = sections.some((section) => section.level === "asset");

  let body: ReactNode;
  if (!manifest) {
    body = (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.noManifest} />
      </p>
    );
  } else if (!patientId) {
    body = null;
  } else if (annotations.isError && !unreachable) {
    body = (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, annotations.error)}
      </p>
    );
  } else if (!ready) {
    body = (
      <p role="status" className="text-sm text-fg-muted" data-guide="tasks-loading">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  } else if (sections.length === 0 && !imagePicker) {
    body = (
      <EmptyState
        size="compact"
        title={<FormattedMessage {...messages.noTasks} />}
        description={<FormattedMessage {...messages.noTasksNext} />}
        data-guide="no-tasks"
      />
    );
  } else if (mode === "review") {
    body = sections.map((section) => (
      <ReviewSection
        key={`${section.level}-${section.target.id}`}
        projectId={project.id}
        section={section}
        heading={heading(section)}
        annotations={annotations.data ?? []}
        registry={registry}
        userId={userId}
        emails={emails}
        readers={readers}
        canReview={canReview}
        taskName={(task) => nameOf(task.name, placeholder)}
        onVerdict={verdict}
        reviews={reviews}
        labelmaps={labelmaps}
        regionTasks={regionTasksFor}
        manifestVersion={manifest.manifestVersion}
        onRecorded={refresh}
      />
    ));
  } else {
    body = (
      <>
        {unreachable && (
          <p role="status" className="text-xs text-fg-muted" data-guide="tasks-offline">
            <FormattedMessage {...messages.offline} />
          </p>
        )}
        {sections.map((section) => (
          <AnnotateSection
            key={`${section.level}-${section.target.id}`}
            submission={submission}
            projectId={project.id}
            section={section}
            heading={heading(section)}
            slots={slots}
            session={session}
            registry={registry}
            context={context}
            mine={mine.byId}
            canWrite={canWrite}
            active={activeShape?.key ?? activeMask?.key ?? active?.key}
            onActivate={setFocused}
            onChange={change}
            onSubmitted={refresh}
            canReview={canReview}
            onVerdict={verdict}
            reviews={reviews}
            taskName={(task) => nameOf(task.name, placeholder)}
            shapes={shapes}
            toolKeys={toolKeys}
            labelmaps={labelmaps}
            annotations={annotations.data ?? []}
            guidelines={manifest?.guides?.tasks}
            parents={parents.filter((parent) => parent.targetId === section.target.id)}
            regionTasks={regionTasksFor}
            attach={attachFor(section)}
            recordParent={parentFor(section)}
          >
            {section.level === "asset" ? imagePicker : null}
          </AnnotateSection>
        ))}
        {imagePicker && !assetSection && (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            {imagePicker}
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.chooseImage} />
            </p>
          </div>
        )}
      </>
    );
  }

  return (
    <AnnotationServicesContext.Provider value={services}>
      <div className="flex flex-col gap-3" data-guide="task-panel">
        {DIGITS.slice(0, activeCount).map((digit, index) => (
          <DigitShortcut
            key={digit}
            digit={digit}
            label={intl.formatMessage(activeShape || activeMask ? labelShortcut : optionShortcut, {
              n: index + 1,
              task: activeName,
            })}
            run={() => pick(index)}
          />
        ))}
        {summary}
        {canWrite && <DeviceDraftsNotice device={session.device} />}
        <UnsavedDrafts entries={unsaved} />
        <div className="flex flex-wrap items-end justify-between gap-2">
          {(canReview || seesOpinions) && (
            <ToggleButtonGroup
              label={intl.formatMessage(messages.mode)}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[mode]}
              onSelectionChange={(keys) => {
                const [key] = [...keys];
                if (key === "annotate" || key === "review") onModeChange(key);
              }}
              data-guide="task-mode"
            >
              <ToggleButton id="annotate">
                <FormattedMessage {...messages.annotate} />
              </ToggleButton>
              <ToggleButton id="review" data-guide="task-mode-review">
                <FormattedMessage {...(canReview ? messages.review : messages.opinions)} />
              </ToggleButton>
            </ToggleButtonGroup>
          )}
          {canWrite && manifest && (
            <Button onPress={() => void next()} isDisabled={queue.busy} data-guide="next-item">
              <FormattedMessage {...messages.next} />
              <ArrowRight aria-hidden />
            </Button>
          )}
        </div>
        {queue.empty && (
          <EmptyState
            size="compact"
            title={<FormattedMessage {...messages.queueEmpty} />}
            description={<FormattedMessage {...messages.queueEmptyNext} />}
            data-guide="queue-empty"
          />
        )}
        {queue.error && (
          <p role="alert" className="text-sm text-error-fg">
            {queue.error}
          </p>
        )}
        <ProcessorNamesProvider projectId={project.id}>{body}</ProcessorNamesProvider>
        {progress.data && progress.data.tasks.length > 0 && (
          <ProgressList
            progress={progress.data.tasks}
            tasks={tasksById}
            placeholder={placeholder}
          />
        )}
      </div>
    </AnnotationServicesContext.Provider>
  );
}
