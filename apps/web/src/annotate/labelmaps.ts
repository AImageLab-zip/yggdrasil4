/**
 * The workspace's labelmaps (spec §6, §12; `specs/geometry/volume-v1.md` §6): segmentation masks
 * as the viewers' `LabelmapLayer` sees them, and the segmentation tool the reader armed in the
 * task panel.
 *
 * The reader's mask of a labelmap task on the open series is a working copy in page memory,
 * painted by the volume viewer. A moment after the strokes stop it is written as a gzipped NIfTI
 * on the series' geometry, encrypted as a derived asset of the series and uploaded; the slot of
 * the annotation session then takes a body naming that asset, and the session saves it as a
 * revision listing the asset. Others' masks (review, processor proposals) are shown read-only
 * when the reader asks for them. Strokes and interpolations go on the undo stack.
 *
 * Masks are plaintext only in memory: they are dropped when the keys lock.
 */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  type LabelmapData,
  readLabelmapInWorker,
  sameGeometry,
  writeLabelmap,
} from "@yggdrasil/cornerstone/labelmap";
import type {
  AnnotationTypePlugin,
  LabelmapSegmentRef,
  PluginRegistry,
  ShapeLabel,
} from "@yggdrasil/plugin-api";
import type { Manifest, Name, Selector, Task, VolumeGeometry } from "@yggdrasil/specs";
import {
  applyDiff,
  type BrushMode,
  interpolateSlices,
  Labelmap,
  type LabelmapDiff,
  type LabelmapLayer,
  type LabelmapSegment,
  type SegmentationTool,
  type ShownLabelmap,
  type UndoStack,
} from "@yggdrasil/viewer-shell";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { ApiError, api, unwrap } from "../api/client.ts";
import { onLock } from "../crypto/keys.ts";
import { assetLoader } from "../data/assets.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { uploadAssets } from "../upload/client.ts";
import { isTransient } from "../upload/retry.ts";
import { sealAssetSource } from "../upload/sealing.ts";
import { isProblem, type OpenedAnnotation } from "./api.ts";
import { type AnnotationSession, editable, type SlotState } from "./session.ts";

const messages = defineMessages({
  erase: { id: "labelmaps.undo.erase", defaultMessage: "Erase" },
});
const paintMessage = defineMessage<{ label: string }>({
  id: "labelmaps.undo.paint",
  defaultMessage: "Paint {label}",
});
const interpolateMessage = defineMessage<{ label: string }>({
  id: "labelmaps.undo.interpolate",
  defaultMessage: "Interpolate {label}",
});

/** The selector of a labelmap of a whole volume (`selectors-v1`). */
export const VOXEL_SELECTOR: Selector = { space: "voxel", frameOfReference: "series" };

/** Brush diameters the panel offers, in millimetres. */
export const BRUSH_SIZES = { min: 1, max: 100, initial: 10 } as const;

/** Delay from the last stroke to saving the mask. */
const SAVE_DELAY_MS = 1500;
const RETRY_MS = 5000;

/** A labelmap task's type, resolved: its labelmap tool and checked config. */
export interface LabelmapTask {
  readonly task: Task;
  readonly type: AnnotationTypePlugin & {
    readonly labelmap: NonNullable<AnnotationTypePlugin["labelmap"]>;
  };
  readonly labels: readonly ShapeLabel[];
}

/** The labelmap tasks of a manifest, by ID, with their labels. */
export function labelmapTasks(
  manifest: Manifest | undefined,
  registry: PluginRegistry,
): ReadonlyMap<string, LabelmapTask> {
  const tasks = new Map<string, LabelmapTask>();
  for (const task of manifest?.tasks ?? []) {
    const type = registry.annotationType(task.type);
    if (!type?.labelmap) continue;
    const config = type.config.validate(task.config ?? {});
    tasks.set(task.id, {
      task,
      type: type as LabelmapTask["type"],
      labels: config.ok ? type.labelmap.labels(config.value) : [],
    });
  }
  return tasks;
}

/** The voxel value the reader paints a label with: its place in the task's list, from 1. */
export const valueOfLabel = (entry: LabelmapTask, labelId: string) =>
  entry.labels.findIndex(({ id }) => id === labelId) + 1;

/** How the store reads and writes mask assets (the API and the crypto worker, or a test's). */
export interface LabelmapIo {
  /** The plaintext of mask asset `assetId`. */
  read(assetId: string): Promise<Uint8Array>;
  /** Reads a mask's plaintext on `geometry` (in a worker: one hostile file fails only it). */
  parse(bytes: Uint8Array, geometry: VolumeGeometry): Promise<LabelmapData>;
  /** Encrypts and uploads a mask of series `seriesId` as a derived asset; returns its ID. */
  write(seriesId: string, plaintext: Uint8Array<ArrayBuffer>): Promise<string>;
}

/** Mask assets through the API: rows by ID, chunks through the asset loader, derived uploads. */
export function apiIo(queryClient: QueryClient, projectId: string): LabelmapIo {
  const meta = { kind: "asset", format: "nifti", mediaType: "application/gzip" } as const;
  return {
    parse: readLabelmapInWorker,
    async read(assetId) {
      const row = unwrap(
        await api.GET("/v1/projects/{project_id}/assets/{asset_id}", {
          params: { path: { project_id: projectId, asset_id: assetId } },
        }),
      );
      return assetLoader(projectId).read(row);
    },
    async write(seriesId, plaintext) {
      const attempt = async () => {
        // The worker takes the buffer it seals: keep this one for a second attempt.
        const source = await sealAssetSource(projectId, seriesId, plaintext.slice(), meta);
        await uploadAssets(projectId, [{ ...source, slot: { ...source.slot, role: "derived" } }]);
        return source.slot.id;
      };
      try {
        return await attempt();
      } catch (error) {
        if (!isProblem(error, "stale-epoch")) throw error;
        await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
        return attempt();
      }
    },
  };
}

/** Where the reader's mask of a slot stands. */
export interface WorkingState {
  /** Strokes not saved yet. */
  readonly dirty: boolean;
  readonly saving: boolean;
  /** Why the last save failed (a problem slug, `offline`); offline saves are retried. */
  readonly error?: string;
}

interface Working {
  readonly labelmap: Labelmap;
  readonly seriesId: string;
  /** The mask asset the copy was loaded from or saved as; undefined before its first save. */
  saved?: string;
  dirty: boolean;
  saving: boolean;
  error?: string;
  derivedFrom?: readonly string[];
}

type Loaded = { readonly labelmap: Labelmap } | { readonly error: string };

function errorCode(error: unknown): string {
  if (isTransient(error)) return "offline";
  if (error instanceof ApiError) return error.slug || `http-${error.status}`;
  if (error instanceof Error && "code" in error) return String(error.code);
  return "error";
}

/**
 * The masks of the workspace: read-only masks by asset, the reader's working copies by slot,
 * and their saving. React reads it through `subscribe` and `version`.
 */
export class LabelmapStore {
  private readonly masks = new Map<string, { seriesId: string; loaded?: Loaded }>();
  private readonly working = new Map<string, Working>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Map<string, Promise<void>>();
  /** Slots whose saved mask could not be read, with the reason. */
  private readonly failed = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  version = 0;
  /** The labelmap tasks of the manifest on screen; the page keeps it current. */
  tasks: ReadonlyMap<string, LabelmapTask> = new Map();

  constructor(
    private readonly io: LabelmapIo,
    private readonly session: AnnotationSession,
    private readonly delayMs = SAVE_DELAY_MS,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private notify(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  /** A mask asset of series `seriesId` read on `geometry`; undefined while it loads. */
  mask(assetId: string, seriesId: string, geometry: VolumeGeometry): Loaded | undefined {
    const known = this.masks.get(assetId);
    if (known) return known.loaded;
    const entry: { seriesId: string; loaded?: Loaded } = { seriesId };
    this.masks.set(assetId, entry);
    const generation = this.generation;
    void this.io
      .read(assetId)
      .then((bytes) => this.io.parse(bytes, geometry))
      .then(
        ({ voxels }): Loaded => ({ labelmap: new Labelmap(geometry, voxels) }),
        (error: unknown): Loaded => ({ error: errorCode(error) }),
      )
      .then((loaded) => {
        if (generation !== this.generation || this.masks.get(assetId) !== entry) return;
        entry.loaded = loaded;
        this.notify();
      });
    return undefined;
  }

  /**
   * The reader's working copy of slot `key` (its value `state.value`) on `geometry`: the copy
   * held, or one made from the saved mask once it loads. Null while loading or when the slot
   * has no mask yet; an error code when the mask cannot be read.
   */
  workingFor(
    key: string,
    state: SlotState,
    entry: LabelmapTask,
    geometry: VolumeGeometry,
  ): Labelmap | null | { error: string } {
    const held = this.working.get(key);
    const body = state.value as never;
    const mask = body === undefined ? undefined : entry.type.labelmap.mask(body);
    // A copy with unsaved strokes, or holding what the slot names, stays.
    if (held && (held.dirty || held.saving || held.saved === mask || mask === undefined)) {
      return held.labelmap;
    }
    if (mask === undefined) return null;
    const loaded = this.mask(mask, state.info.target.id, geometry);
    if (!loaded) return null;
    if ("error" in loaded) {
      this.failed.set(key, loaded.error);
      return loaded;
    }
    this.failed.delete(key);
    const values = new Map(
      entry.type.labelmap
        .segments(body)
        .map(({ value, label }): [number, number] => [value, valueOfLabel(entry, label)])
        .filter(([, value]) => value > 0),
    );
    const copy = loaded.labelmap.mapped(values, entry.labels.length);
    this.working.set(key, {
      labelmap: copy,
      seriesId: state.info.target.id,
      saved: mask,
      dirty: false,
      saving: false,
      derivedFrom: state.derivedFrom,
    });
    return copy;
  }

  /** An empty working copy for slot `key`, so the reader can paint a first stroke. */
  create(key: string, seriesId: string, entry: LabelmapTask, geometry: VolumeGeometry): void {
    if (this.working.has(key)) return;
    this.working.set(key, {
      labelmap: Labelmap.empty(geometry, entry.labels.length),
      seriesId,
      dirty: false,
      saving: false,
    });
    this.notify();
  }

  /** The working copy of slot `key`, if one is held. */
  labelmap(key: string): Labelmap | undefined {
    return this.working.get(key)?.labelmap;
  }

  /** Why slot `key`'s saved mask could not be read, if it could not. */
  loadError(key: string): string | undefined {
    return this.failed.get(key);
  }

  state(key: string): WorkingState | undefined {
    const held = this.working.get(key);
    return held && { dirty: held.dirty, saving: held.saving, error: held.error };
  }

  /** The reader changed slot `key`'s mask (a stroke, an undo): save it a moment later. */
  edited(key: string): void {
    const held = this.working.get(key);
    if (!held) return;
    held.dirty = true;
    held.error = undefined;
    this.notify();
    this.schedule(key, this.delayMs);
  }

  /**
   * Makes the slot's mask a copy of another annotation's (a processor proposal), with its values
   * mapped to the task's labels, and saves it with `derivedFrom` naming that annotation.
   */
  async start(
    key: string,
    seriesId: string,
    entry: LabelmapTask,
    from: OpenedAnnotation,
    geometry: VolumeGeometry,
  ): Promise<void> {
    const body = from.body as never;
    const mask = entry.type.labelmap.mask(body);
    const loaded = await new Promise<Loaded>((resolve) => {
      const check = () => {
        const now = this.mask(mask, seriesId, geometry);
        if (!now) return false;
        resolve(now);
        return true;
      };
      if (check()) return;
      const unsubscribe = this.subscribe(() => {
        if (check()) unsubscribe();
      });
    });
    if ("error" in loaded) throw new Error(loaded.error);
    const values = new Map(
      entry.type.labelmap
        .segments(body)
        .map(({ value, label }): [number, number] => [value, valueOfLabel(entry, label)])
        .filter(([, value]) => value > 0),
    );
    const held = this.working.get(key);
    const copy = loaded.labelmap.mapped(values, entry.labels.length);
    this.working.set(key, {
      labelmap: copy,
      seriesId,
      saved: held?.saved,
      dirty: true,
      saving: false,
      derivedFrom: [from.row.id],
    });
    this.notify();
    await this.save(key);
  }

  private schedule(key: string, delay: number): void {
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.save(key);
      }, delay),
    );
  }

  /** Saves slot `key`'s strokes now: the mask as a new asset, then the slot's body. */
  save(key: string): Promise<void> {
    const running = this.inflight.get(key);
    if (running) return running.then(() => this.save(key));
    const held = this.working.get(key);
    if (!held?.dirty) return Promise.resolve();
    const promise = this.write(key, held).finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  private async write(key: string, held: Working): Promise<void> {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    const state = this.session.get(key);
    const entry = state && this.tasks.get(state.info.taskId);
    if (!state || !entry || !editable(state)) {
      held.error = state && !editable(state) ? "not-editable" : "no-slot";
      this.notify();
      return;
    }
    const generation = this.generation;
    held.dirty = false;
    held.saving = true;
    held.error = undefined;
    this.notify();
    try {
      const { labelmap } = held;
      const segments: LabelmapSegmentRef[] = labelmap.values().flatMap((value) => {
        const label = entry.labels[value - 1];
        return label ? [{ value, label: label.id }] : [];
      });
      const plaintext = await writeLabelmap(labelmap);
      const assetId = await this.io.write(held.seriesId, plaintext);
      if (generation !== this.generation) return;
      held.saved = assetId;
      this.session.change(key, entry.type.labelmap.body(assetId, segments), {
        derivedFrom: held.derivedFrom,
      });
    } catch (error) {
      held.dirty = true;
      held.error = errorCode(error);
      console.error(error);
    } finally {
      held.saving = false;
      if (generation === this.generation) {
        this.notify();
        if (held.dirty) this.schedule(key, held.error ? RETRY_MS : this.delayMs);
      }
    }
  }

  /** Saves every working copy with strokes (of `keys`, when given) now. */
  async flush(keys?: readonly string[]): Promise<void> {
    const wanted = keys ? new Set(keys) : undefined;
    const pending = [...this.working]
      .filter(([key, held]) => (!wanted || wanted.has(key)) && (held.dirty || held.saving))
      .map(([key]) => this.save(key));
    await Promise.all(pending);
  }

  /** Drops what other series hold, unless it has strokes not saved yet. */
  prune(seriesId: string | undefined): void {
    for (const [key, held] of this.working) {
      if (held.seriesId !== seriesId && !held.dirty && !held.saving) this.working.delete(key);
    }
    for (const [assetId, { seriesId: of }] of this.masks) {
      if (of !== seriesId) this.masks.delete(assetId);
    }
  }

  /** Forgets every mask (the keys locked). */
  clear(): void {
    this.generation++;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.working.clear();
    this.masks.clear();
    this.failed.clear();
    this.notify();
  }
}

/** The tool the reader armed: a labelmap task, one of its labels, and the brush settings. */
export interface ArmedSegmentation {
  readonly taskId: string;
  readonly labelId: string;
}

export interface BrushSettings {
  readonly mode: BrushMode;
  readonly size: number;
  readonly range: { readonly lower?: number; readonly upper?: number };
}

export interface WorkspaceLabelmaps {
  readonly layer: LabelmapLayer;
  readonly tasks: ReadonlyMap<string, LabelmapTask>;
  readonly tool: ArmedSegmentation | null;
  readonly brush: BrushSettings;
  /** The open series' geometry once its viewer laid it out (null: it shows no volume). */
  readonly geometry: VolumeGeometry | null | undefined;
  readonly store: LabelmapStore;
  arm(taskId: string, labelId?: string, mode?: BrushMode): void;
  disarm(): void;
  setBrush(change: Partial<BrushSettings>): void;
  /** Interpolates the armed label between the slices it is painted on; false if nothing to do. */
  interpolate(): boolean;
  /** Another annotation's mask shown in the viewer, or hidden. */
  readonly shown: ReadonlySet<string>;
  toggle(annotationId: string): void;
  /** Why a shown annotation's mask cannot be read (an error code), if it cannot. */
  unreadable(annotationId: string): string | undefined;
  /** Starts the reader's mask of slot `key` from annotation `from` (an edited proposal). */
  start(key: string, from: OpenedAnnotation): Promise<void>;
}

export interface LabelmapsOptions {
  readonly projectId: string;
  readonly session: AnnotationSession;
  readonly manifest: Manifest | undefined;
  readonly registry: PluginRegistry;
  readonly annotations: readonly OpenedAnnotation[] | undefined;
  readonly userId: string;
  readonly review: boolean;
  readonly canWrite: boolean;
  /** The open series: the only one masks are painted on. */
  readonly seriesId: string | undefined;
  readonly undo: UndoStack;
}

const nameOf = (text: Name) => (typeof text === "string" ? text : "…");

export function useWorkspaceLabelmaps({
  projectId,
  session,
  manifest,
  registry,
  annotations,
  userId,
  review,
  canWrite,
  seriesId,
  undo,
}: LabelmapsOptions): WorkspaceLabelmaps {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [store] = useState(() => new LabelmapStore(apiIo(queryClient, projectId), session));
  const tasks = useMemo(() => labelmapTasks(manifest, registry), [manifest, registry]);
  store.tasks = tasks;
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  const slots = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getSnapshot(),
  );
  const [geometries, setGeometries] = useState<ReadonlyMap<string, VolumeGeometry | null>>(
    new Map(),
  );
  const [tool, setTool] = useState<ArmedSegmentation | null>(null);
  const [brush, setBrushState] = useState<BrushSettings>({
    mode: "brush",
    size: BRUSH_SIZES.initial,
    range: {},
  });
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => onLock(() => store.clear()), [store]);
  // Leaving the workspace saves what is pending.
  useEffect(() => () => void store.flush(), [store]);
  // Another series: masks of the others go, once saved.
  useEffect(() => {
    void store.flush().then(() => store.prune(seriesId));
  }, [store, seriesId]);

  const geometry = seriesId === undefined ? undefined : geometries.get(seriesId);
  const painting = canWrite && !review;

  /** The reader's labelmap slots on the open series, by key. */
  const ownSlots = useMemo(() => {
    const own = new Map<string, { state: SlotState; entry: LabelmapTask }>();
    for (const [key, state] of slots) {
      const entry = tasks.get(state.info.taskId);
      if (entry && state.info.target.kind === "series" && state.info.target.id === seriesId) {
        own.set(key, { state, entry });
      }
    }
    return own;
  }, [slots, tasks, seriesId]);

  const segmentsOf = (entry: LabelmapTask): LabelmapSegment[] =>
    entry.labels.map((label, index) => ({
      value: index + 1,
      color: label.color,
      label: nameOf(label.name),
    }));

  const labelmaps = useMemo((): ShownLabelmap[] => {
    if (!seriesId || !geometry) return [];
    const list: ShownLabelmap[] = [];
    const held = new Set<string>();
    for (const [key, { state, entry }] of ownSlots) {
      if (state.server) held.add(state.server.id);
      const labelmap = store.workingFor(key, state, entry, geometry);
      if (labelmap === null && state.value === undefined && !store.labelmap(key)) continue;
      list.push({
        key,
        seriesId,
        labelmap: labelmap instanceof Labelmap ? labelmap : null,
        segments: segmentsOf(entry),
        editable: painting && editable(state),
        own: true,
      });
    }
    for (const { row, body } of annotations ?? []) {
      if (!shown.has(row.id) || held.has(row.id) || row.deletedAt !== null) continue;
      if (row.target.id !== seriesId || body === undefined) continue;
      const entry = tasks.get(row.task.split("@")[0] ?? "");
      if (!entry) continue;
      const loaded = store.mask(entry.type.labelmap.mask(body as never), seriesId, geometry);
      const actor = row.provenance.actor;
      list.push({
        key: `saved|${row.id}`,
        seriesId,
        labelmap: loaded && "labelmap" in loaded ? loaded.labelmap : null,
        segments: entry.type.labelmap.segments(body as never).map(({ value, label }) => {
          const known = entry.labels.find(({ id }) => id === label);
          return {
            value,
            color: known?.color ?? "#9a9a9a",
            label: known ? nameOf(known.name) : label,
          };
        }),
        editable: false,
        own: actor.kind === "user" && actor.id === userId,
      });
    }
    return list;
  }, [ownSlots, annotations, shown, tasks, geometry, seriesId, painting, userId, store, version]);

  // The armed task's slot on the open series, and its working copy (an empty one to start).
  const armed = tool && tasks.get(tool.taskId);
  const armedKey = armed
    ? [...ownSlots].find(([, { entry }]) => entry.task.id === armed.task.id)?.[0]
    : undefined;
  const armedState = armedKey ? ownSlots.get(armedKey)?.state : undefined;
  useEffect(() => {
    if (!armed || !armedKey || !armedState || !geometry || !seriesId) return;
    if (armedState.value === undefined && editable(armedState)) {
      store.create(armedKey, seriesId, armed, geometry);
    }
  }, [armed, armedKey, armedState, geometry, seriesId, store]);

  const segmentationTool = useMemo((): SegmentationTool | null => {
    if (!tool || !armed || !armedKey || !painting) return null;
    const value = valueOfLabel(armed, tool.labelId);
    const label = armed.labels[value - 1];
    if (!label) return null;
    return {
      key: armedKey,
      value,
      color: label.color,
      label: nameOf(label.name),
      mode: brush.mode,
      size: brush.size,
      range: brush.range,
    };
  }, [tool, armed, armedKey, painting, brush]);

  /** Records a change of slot `key`'s mask on the undo stack and saves it. */
  const record = (key: string, label: string, diff: LabelmapDiff) => {
    store.edited(key);
    undo.push({
      label,
      undo: () => {
        const labelmap = store.labelmap(key);
        if (!labelmap) return;
        applyDiff(labelmap, diff, "before");
        store.edited(key);
      },
      redo: () => {
        const labelmap = store.labelmap(key);
        if (!labelmap) return;
        applyDiff(labelmap, diff, "after");
        store.edited(key);
      },
    });
  };

  const layer: LabelmapLayer = {
    labelmaps,
    tool: segmentationTool,
    geometry: (series, next) =>
      setGeometries((previous) => {
        const old = previous.get(series);
        if (old === next || (old && next && sameGeometry(old, next))) return previous;
        return new Map(previous).set(series, next);
      }),
    stroke: (key, diff) => {
      const now = segmentationTool;
      const label =
        now?.mode === "eraser"
          ? intl.formatMessage(messages.erase)
          : intl.formatMessage(paintMessage, { label: now?.label ?? "" });
      record(key, label, diff);
    },
    disarm: () => setTool(null),
  };

  return {
    layer,
    tasks,
    tool: segmentationTool ? tool : null,
    brush,
    geometry,
    store,
    arm: (taskId, labelId, mode) => {
      const entry = tasks.get(taskId);
      const label = labelId ?? (tool?.taskId === taskId ? tool.labelId : entry?.labels[0]?.id);
      if (!entry || !label) return;
      setTool({ taskId, labelId: label });
      if (mode) setBrushState((previous) => ({ ...previous, mode }));
    },
    disarm: () => setTool(null),
    setBrush: (change) => setBrushState((previous) => ({ ...previous, ...change })),
    interpolate: () => {
      if (!segmentationTool || segmentationTool.mode === "eraser") return false;
      const labelmap = store.labelmap(segmentationTool.key);
      if (!labelmap) return false;
      const axis = labelmap.axis === 0 || labelmap.axis === 1 ? labelmap.axis : 2;
      const diff = interpolateSlices(labelmap, segmentationTool.value, axis);
      if (!diff) return false;
      record(
        segmentationTool.key,
        intl.formatMessage(interpolateMessage, { label: segmentationTool.label }),
        diff,
      );
      return true;
    },
    shown,
    unreadable: (annotationId) => {
      if (!shown.has(annotationId) || !seriesId || !geometry) return undefined;
      const opened = annotations?.find(({ row }) => row.id === annotationId);
      const entry = opened && tasks.get(opened.row.task.split("@")[0] ?? "");
      if (!opened?.body || !entry) return undefined;
      const loaded = store.mask(entry.type.labelmap.mask(opened.body as never), seriesId, geometry);
      return loaded && "error" in loaded ? loaded.error : undefined;
    },
    toggle: (annotationId) =>
      setShown((previous) => {
        const next = new Set(previous);
        if (next.has(annotationId)) next.delete(annotationId);
        else next.add(annotationId);
        return next;
      }),
    start: async (key, from) => {
      const state = session.get(key);
      const entry = state && tasks.get(state.info.taskId);
      if (!state || !entry || !geometry || state.info.target.kind !== "series") return;
      await store.start(key, state.info.target.id, entry, from, geometry);
    },
  };
}
