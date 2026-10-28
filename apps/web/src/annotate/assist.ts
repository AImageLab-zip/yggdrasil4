/**
 * Smart segment (spec §12): a segmentation tool backed by an interactive processor (SAM, for
 * example), next to paint, threshold, erase and grow on labelmap tasks and next to the drawing
 * tools on polygon tasks bound to the processor's outputs. A session (a job of that processor on
 * the open series: its keys granted, its statement signed) opens when the item opens in
 * annotation mode, so the processor loads the series while the reader looks at it. With the tool
 * armed (S), a click on a slice is a point inside the object, a right click (or Alt-click) a point
 * outside it, and a drag a box around it when the processor takes boxes; every prompt on the same
 * slice refines the result. The result is a preview: Enter accepts it into the current label as
 * one undoable change that autosaves like every other (painted on the reader's mask, or added as
 * a polygon of theirs), Escape discards it. A saved mask not opened yet is opened first, and the
 * result is applied once it has loaded; a mask the reader cannot change keeps the preview and says
 * so.
 *
 * The session ends when the reader leaves the series, annotation mode or the workspace, locks or
 * signs out, and on the server's side after the idle time; arming the tool again opens another.
 * Its prompts and masks are sealed in the crypto worker (`processors/session.ts`); a mask lives
 * only in page memory until it is accepted.
 */
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { indexToWorld } from "@yggdrasil/cornerstone/geometry";
import type { Manifest, ProcessorDescriptor, Selector, VolumeGeometry } from "@yggdrasil/specs";
import {
  type AssistBox,
  type AssistLayer,
  type AssistPoint,
  Labelmap,
  type Shape,
  type ShownLabelmap,
} from "@yggdrasil/viewer-shell";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { defineMessage, useIntl } from "react-intl";
import { beforeLock } from "../crypto/keys.ts";
import { descriptorCheckQuery, type Processor, processorsQuery } from "../processors/api.ts";
import {
  decodeMask,
  InteractiveSession,
  type SessionMessage,
  type SessionStatus,
} from "../processors/session.ts";
import { isVisitor, type Project } from "../projects/data.ts";
import type { WorkspaceLabelmaps } from "./labelmaps.ts";
import { maskOutline } from "./outline.ts";
import { logProcess } from "./processLog.ts";
import { assistOffered, randomisedTasks } from "./research.ts";
import type { WorkspaceShapes } from "./shapes.ts";
import { interactiveTasks, refuseVisitor } from "./visitorTools.ts";

const applyMessage = defineMessage<{ label: string }>({
  id: "smartSegment.undo",
  defaultMessage: "Smart segment {label}",
});

/** An interactive processor a task can use: registered, verified, bound to the task. */
export interface AssistProcessor {
  readonly processor: Processor;
  readonly descriptor: ProcessorDescriptor;
}

/** What the smart segment tool is armed for: a task, one of its labels, and the processor. */
export interface AssistTask {
  readonly taskId: string;
  readonly labelId: string;
  readonly kind: "labelmap" | "polygon";
  readonly processorId: string;
}

/** A mask the processor proposed for one slice of the open series. */
export interface AssistProposal {
  readonly id: number;
  readonly axis: 0 | 1 | 2;
  readonly slice: number;
  readonly width: number;
  readonly height: number;
  /** One byte per pixel `x + width·y`, 1 inside. */
  readonly mask: Uint8Array;
  readonly score?: number;
}

/** The prompt on one slice: every point placed there, and the box dragged. */
export interface AssistPrompt {
  readonly axis: 0 | 1 | 2;
  readonly slice: number;
  readonly points: readonly AssistPoint[];
  readonly box: AssistBox | null;
}

export interface WorkspaceAssist {
  /** For the viewers: where the pointer prompts, and the points and box placed. */
  readonly layer: AssistLayer;
  /** The interactive processors task `taskId` can use on the open series (none: no tool). */
  processorsFor(taskId: string): readonly AssistProcessor[];
  /**
   * Whether task `taskId` shows the tool: it has processors, or, for a visitor of a demo project,
   * the manifest binds one to it (the tool is there, and using it says visitors cannot).
   */
  offers(taskId: string): boolean;
  /** The task the tool is armed for. */
  readonly on: AssistTask | null;
  /** The session's state (opened with the item, before the tool is armed). */
  readonly status: SessionStatus | null;
  /** How long the last result took, in milliseconds. */
  readonly latency: number | null;
  /** A prompt waits for its result. */
  readonly pending: boolean;
  /** Points or a box are placed. */
  readonly prompting: boolean;
  /** The latest result on the slice prompted. */
  readonly proposal: AssistProposal | null;
  /**
   * Where that result stands: shown, waiting for Enter (`preview`), nothing found (`empty`),
   * accepted and waiting for the mask to open (`opening`), or not accepted because the reader
   * cannot change the mask (`locked`).
   */
  readonly result: "preview" | "empty" | "opening" | "locked" | null;
  /** What the processor could not answer, in its words. */
  readonly error: string | null;
  /**
   * Arms the tool on `taskId` (with `labelId`, else the label it had, else the first; with
   * `processorId`, else the session's processor, else the first bound to the task).
   */
  arm(taskId: string, labelId?: string, processorId?: string): void;
  /** Puts the tool down, discarding the prompt. */
  disarm(): void;
  setLabel(labelId: string): void;
  /** Accepts the result into the current label (Enter); false when there is none. */
  accept(): boolean;
  /** Discards the prompt and its result. */
  discard(): void;
  /** Escape: discards the prompt, else puts the tool down; false when neither applies. */
  cancel(): boolean;
  /** A result not accepted, as the labelmap layer shows it (labelmap tasks). */
  readonly shownLabelmap: ShownLabelmap | null;
  /** A result not accepted, its outline as the shape layer shows it (polygon tasks). */
  readonly shownShape: Shape | null;
}

export interface AssistOptions {
  readonly project: Project;
  readonly manifest: Manifest | undefined;
  /** The open series: its ID, modality entry and modality plugin. */
  readonly series:
    | { readonly id: string; readonly modality: string; readonly plugin: string }
    | undefined;
  readonly labelmaps: WorkspaceLabelmaps;
  readonly shapes: WorkspaceShapes;
  /** The reader may write (annotation mode, not review). */
  readonly canWrite: boolean;
  /** The image open in the series, for the arms of image-level tasks' randomised AI help. */
  readonly assetId?: string;
}

/** The other two index axes of a slice across `axis`, in increasing order: its x and y. */
export function planeAxes(axis: 0 | 1 | 2): [0 | 1 | 2, 0 | 1 | 2] {
  return axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
}

/** Voxel `[i, j, k]` of pixel (x, y) of slice `slice` across `axis`. */
export function voxelOf(
  axis: 0 | 1 | 2,
  slice: number,
  x: number,
  y: number,
): [number, number, number] {
  const [u, v] = planeAxes(axis);
  const index: [number, number, number] = [0, 0, 0];
  index[axis] = slice;
  index[u] = x;
  index[v] = y;
  return index;
}

/** The linear indices (`i + I·(j + J·k)`) of the proposal's pixels inside the object. */
export function proposalVoxels(proposal: AssistProposal, geometry: VolumeGeometry): number[] {
  const [I, J] = geometry.dimensions;
  const out: number[] = [];
  const { width, height, mask, axis, slice } = proposal;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[x + width * y]) continue;
      const [i, j, k] = voxelOf(axis, slice, x, y);
      out.push(i + I * (j + J * k));
    }
  }
  return out;
}

/** The proposal's outline as a polygon selector in patient space on the series' geometry. */
export function proposalSelector(
  proposal: AssistProposal,
  geometry: VolumeGeometry,
): Selector | null {
  const outline = maskOutline(proposal.mask, proposal.width, proposal.height);
  if (!outline || outline.length < 3) return null;
  const ring = outline.map(([x, y]) => [
    ...indexToWorld(geometry, voxelOf(proposal.axis, proposal.slice, x, y)),
  ]);
  const first = ring[0];
  if (first) ring.push([...first]);
  return {
    space: "patient-LPS",
    frameOfReference: "series",
    geometry: { type: "Polygon", coordinates: [ring] },
  } as unknown as Selector;
}

/**
 * The project's processors and the descriptors that verified against what the admin signed:
 * only those may run. `verifiedKey` changes when the verified set does.
 */
export function useVerifiedProcessors(
  projectId: string,
  enabled: boolean,
): {
  processors: readonly Processor[];
  verified: ReadonlyMap<string, ProcessorDescriptor>;
  verifiedKey: string;
} {
  const listed = useQuery({ ...processorsQuery(projectId), enabled });
  const processors = listed.data ?? NONE;
  const checks = useQueries({
    queries: processors.map((processor) => ({
      ...descriptorCheckQuery(projectId, processor),
      enabled,
    })),
  });
  const verified = new Map<string, ProcessorDescriptor>();
  processors.forEach((processor, i) => {
    const check = checks[i]?.data;
    if (check?.status === "verified") verified.set(processor.id, check.descriptor);
  });
  return { processors, verified, verifiedKey: [...verified.keys()].join() };
}

const NONE: readonly Processor[] = [];

/**
 * The randomised tasks whose AI help is withheld on the open item: a series-level task's arm is
 * the series', an image-level task's the open image's (withheld while none is open), and other
 * levels' tools do not run on a series.
 */
async function withheldTasks(
  projectId: string,
  manifest: Manifest | undefined,
  seriesId: string | undefined,
  assetId: string | undefined,
): Promise<Set<string>> {
  const withheld = new Set<string>();
  for (const task of randomisedTasks(manifest)) {
    const target =
      task.level === "series" ? seriesId : task.level === "asset" ? assetId : undefined;
    if (target === undefined || !(await assistOffered(projectId, task, target))) {
      withheld.add(task.id);
    }
  }
  return withheld;
}

/**
 * The interactive processors of `mode` bound to each task, from verified descriptors: those the
 * manifest runs as `interactive`, with per-job access, reading the open series' modality.
 */
export function interactiveByTask(
  processors: readonly Processor[],
  manifest: Manifest | undefined,
  verified: ReadonlyMap<string, ProcessorDescriptor>,
  plugin: string | undefined,
  mode: "segment" | "transcribe",
): Map<string, AssistProcessor[]> {
  const byTask = new Map<string, AssistProcessor[]>();
  if (!plugin) return byTask;
  for (const entry of manifest?.processors ?? []) {
    if (entry.trigger !== "interactive") continue;
    for (const processor of processors) {
      const descriptor = verified.get(processor.id);
      if (
        !descriptor ||
        processor.processor !== entry.id ||
        processor.status !== "active" ||
        processor.access !== "per-job" ||
        !descriptor.triggers.includes("interactive") ||
        descriptor.interaction?.mode !== mode ||
        !descriptor.inputs.modalities.includes(plugin)
      ) {
        continue;
      }
      for (const binding of entry.outputs ?? []) {
        if (binding.task === undefined) continue;
        const list = byTask.get(binding.task) ?? [];
        if (!list.some((p) => p.processor.id === processor.id))
          list.push({ processor, descriptor });
        byTask.set(binding.task, list);
      }
    }
  }
  return byTask;
}

export function useAiAssist({
  project,
  manifest,
  series,
  labelmaps,
  shapes,
  canWrite,
  assetId,
}: AssistOptions): WorkspaceAssist {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const canRun =
    canWrite &&
    project.status === "active" &&
    !!project.membership?.permissions.includes("jobs.run");
  const { processors, verified, verifiedKey } = useVerifiedProcessors(project.id, canRun);
  // A visitor of a demo project sees the tool, and gets no AI (`visitorTools.ts`).
  const visitor = canWrite && isVisitor(project);
  const visitorTasks = useMemo(
    () => (visitor ? interactiveTasks(manifest) : new Set<string>()),
    [visitor, manifest],
  );
  // Tasks whose randomised AI help (manifest `randomAssist`) is withheld on the open item.
  const withheld = useQuery({
    queryKey: ["assist-arms", project.id, manifest?.manifestVersion, series?.id, assetId],
    queryFn: () => withheldTasks(project.id, manifest, series?.id, assetId),
    enabled: canRun && series !== undefined && randomisedTasks(manifest).length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    networkMode: "always",
  });
  const randomised = randomisedTasks(manifest).length > 0;
  const byTask = useMemo(() => {
    const found = canRun
      ? interactiveByTask(processors, manifest, verified, series?.plugin, "segment")
      : new Map<string, AssistProcessor[]>();
    if (randomised) {
      // Until the arms are known, randomised tasks offer nothing.
      for (const task of randomisedTasks(manifest)) {
        if (!withheld.data || withheld.data.has(task.id)) found.delete(task.id);
      }
    }
    return found;
  }, [canRun, processors, manifest, verifiedKey, series?.plugin, randomised, withheld.data]);
  // The processor a session opens with when the item opens: the first bound to a task of the
  // series (series-level, of its modality entry).
  const warmProcessor = useMemo(() => {
    if (!series) return undefined;
    for (const task of manifest?.tasks ?? []) {
      if (task.level !== "series" || task.modality !== series.modality) continue;
      const first = byTask.get(task.id)?.[0];
      if (first) return first;
    }
    return undefined;
  }, [byTask, manifest, series?.modality]);

  const [on, setOn] = useState<AssistTask | null>(null);
  // The task armed, for messages handled outside a render (the process log).
  const onRef = useRef(on);
  onRef.current = on;
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [prompt, setPrompt] = useState<AssistPrompt | null>(null);
  const [proposal, setProposal] = useState<AssistProposal | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Why the accepted result is not applied yet (`opening`) or at all (`locked`). */
  const [held, setHeld] = useState<"opening" | "locked" | null>(null);
  const session = useRef<{
    readonly session: InteractiveSession;
    readonly processorId: string;
    /** The processor takes a box. */
    readonly boxes: boolean;
  } | null>(null);
  const nextId = useRef(1);
  const sentAt = useRef(new Map<number, number>());
  /** The latest prompt, sent once the session is ready. */
  const queued = useRef<AssistPrompt | null>(null);
  /** The series a session was opened for with the item (not again until it changes). */
  const warmed = useRef<string | null>(null);

  const resetPrompt = () => {
    setPrompt(null);
    setProposal(null);
    setPendingId(null);
    setError(null);
    setHeld(null);
    sentAt.current.clear();
    queued.current = null;
  };
  const close = () => {
    session.current?.session.close();
    session.current = null;
    setStatus(null);
    setLatency(null);
  };
  const stop = () => {
    close();
    setOn(null);
    resetPrompt();
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  const onMessage = (message: SessionMessage) => {
    const { header } = message;
    const id = typeof header.id === "number" ? header.id : null;
    if (header.type === "mask") {
      // Only the answer to the latest prompt counts.
      if (id === null || id !== nextId.current - 1) return;
      const { axis, slice, width, height, score } = header as Record<string, unknown>;
      if (
        (axis !== 0 && axis !== 1 && axis !== 2) ||
        typeof slice !== "number" ||
        typeof width !== "number" ||
        typeof height !== "number"
      ) {
        setError("malformed");
        return;
      }
      let mask: Uint8Array;
      try {
        mask = decodeMask(message.body, width, height);
      } catch {
        setError("malformed");
        return;
      }
      const started = sentAt.current.get(id);
      const took = started === undefined ? undefined : Math.round(performance.now() - started);
      if (took !== undefined) setLatency(took);
      logProcess({
        type: "assist",
        ...(onRef.current && { task: onRef.current.taskId }),
        action: "result",
        ...(took !== undefined && { durationMs: took }),
      });
      setPendingId(null);
      setError(null);
      setHeld(null);
      setProposal({
        id,
        axis,
        slice,
        width,
        height,
        mask,
        ...(typeof score === "number" && { score }),
      });
    } else if (header.type === "error") {
      if (id !== null && id !== nextId.current - 1) return;
      setPendingId(null);
      setError(typeof header.message === "string" ? header.message : "error");
    }
  };

  /** Sends `next` now, or once the session is ready. */
  const send = (next: AssistPrompt) => {
    const current = session.current;
    if (!current) return;
    if (current.session.status.kind !== "ready") {
      queued.current = next;
      return;
    }
    queued.current = null;
    const [u, v] = planeAxes(next.axis);
    const id = nextId.current++;
    sentAt.current.set(id, performance.now());
    setPendingId(id);
    logProcess({ type: "assist", ...(on && { task: on.taskId }), action: "request" });
    const { box } = next;
    void current.session
      .send({
        header: {
          type: "prompt",
          id,
          axis: next.axis,
          slice: next.slice,
          points: next.points.map((p) => ({ x: p.index[u], y: p.index[v], positive: p.positive })),
          ...(box &&
            current.boxes && {
              box: {
                min: [Math.min(box.from[u], box.to[u]), Math.min(box.from[v], box.to[v])],
                max: [Math.max(box.from[u], box.to[u]), Math.max(box.from[v], box.to[v])],
              },
            }),
        },
        body: new Uint8Array(),
      })
      .then((sent) => {
        if (!sent) setPendingId(null);
      });
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  const open = (choice: AssistProcessor) => {
    close();
    if (!series) return;
    const opened = new InteractiveSession(
      queryClient,
      project.id,
      choice.processor,
      { kind: "series", id: series.id },
      {
        status: (next) => {
          if (session.current?.session !== opened) return;
          setStatus(next);
          // A prompt placed while the processor loaded the series goes now.
          const waiting = queued.current;
          if (next.kind === "ready" && waiting) sendRef.current(waiting);
        },
        message: (message) => {
          if (session.current?.session === opened) onMessage(message);
        },
      },
    );
    session.current = {
      session: opened,
      processorId: choice.processor.id,
      boxes: choice.descriptor.interaction?.prompts?.includes("box") ?? false,
    };
    nextId.current = 1;
    setStatus(opened.status);
    opened.start({}).catch(() => {});
  };
  const openRef = useRef(open);
  openRef.current = open;

  // The session ends with the workspace, another series, and before the keys lock.
  useEffect(() => () => stopRef.current(), []);
  const seriesId = series?.id;
  useEffect(() => {
    stopRef.current();
    warmed.current = null;
  }, [seriesId]);
  // Leaving annotation mode, or a reader who may no longer run processors, ends it too; coming
  // back opens another.
  useEffect(() => {
    if (!canRun) {
      stopRef.current();
      warmed.current = null;
    }
  }, [canRun]);
  useEffect(
    () =>
      beforeLock(async () => {
        stopRef.current();
      }),
    [],
  );
  // Opening the item opens a session, so the processor has the series loaded by the first prompt.
  useEffect(() => {
    if (!canRun || !seriesId || !warmProcessor || session.current) return;
    if (warmed.current === seriesId) return;
    warmed.current = seriesId;
    openRef.current(warmProcessor);
  }, [canRun, seriesId, warmProcessor]);

  // The brush or a drawing tool puts the tool down.
  const toolArmed = labelmaps.tool !== null || shapes.tool !== null;
  useEffect(() => {
    if (toolArmed) {
      setOn(null);
      resetPrompt();
    }
  }, [toolArmed]);

  const geometry = series ? labelmaps.geometryOf({ kind: "series", id: series.id }) : undefined;
  const labelsOf = (task: { kind: AssistTask["kind"]; taskId: string }) =>
    (task.kind === "labelmap"
      ? labelmaps.tasks.get(task.taskId)?.labels
      : shapes.tasks.get(task.taskId)?.labels) ?? [];
  const label = on ? labelsOf(on).find(({ id }) => id === on.labelId) : undefined;
  const labelName = label ? (typeof label.name === "string" ? label.name : "…") : "";
  const color = label?.color ?? "#ffffff";

  // The result over the volume: one scratch mask per session, its last slice cleared.
  const scratch = useRef<{ labelmap: Labelmap; painted: number[] } | null>(null);
  const shownLabelmap = useMemo((): ShownLabelmap | null => {
    if (on?.kind !== "labelmap" || !series || !geometry) {
      scratch.current = null;
      return null;
    }
    const entry = labelmaps.tasks.get(on.taskId);
    let kept = scratch.current;
    if (!kept || kept.labelmap.geometry !== geometry) {
      kept = { labelmap: Labelmap.empty(geometry), painted: [] };
      scratch.current = kept;
    }
    const { labelmap } = kept;
    for (const index of kept.painted) labelmap.voxels[index] = 0;
    kept.painted = proposal ? proposalVoxels(proposal, geometry) : [];
    for (const index of kept.painted) labelmap.voxels[index] = 1;
    labelmap.changed();
    return {
      key: "assist",
      seriesId: series.id,
      labelmap,
      segments: [{ value: 1, color, label: entry ? labelName : "" }],
      editable: false,
      own: false,
    };
  }, [on, series, geometry, proposal, color, labelName, labelmaps.tasks]);

  const shownShape = useMemo((): Shape | null => {
    if (on?.kind !== "polygon" || !series || !geometry || !proposal) return null;
    const selector = proposalSelector(proposal, geometry);
    if (!selector) return null;
    return {
      key: "assist|proposal",
      taskId: on.taskId,
      target: { kind: "series", id: series.id },
      selector,
      color,
      label: labelName,
      editable: false,
      own: false,
      proposal: true,
    };
  }, [on, series, geometry, proposal, color, labelName]);

  const empty = proposal !== null && !proposal.mask.some((value) => value !== 0);
  /** Applies the result to the reader's work, as one undoable change. */
  const apply = (): "applied" | "opening" | "locked" | "none" => {
    if (!on || !proposal || empty || !geometry || !series) return "none";
    const undoLabel = intl.formatMessage(applyMessage, { label: labelName });
    if (on.kind === "labelmap") {
      const painted = labelmaps.paint(
        on.taskId,
        on.labelId,
        proposalVoxels(proposal, geometry),
        undoLabel,
      );
      return painted === "painted" || painted === "unchanged"
        ? "applied"
        : painted === "loading"
          ? "opening"
          : "locked";
    }
    const selector = proposalSelector(proposal, geometry);
    return selector !== null &&
      shapes.addShape(on.taskId, on.labelId, { kind: "series", id: series.id }, selector)
      ? "applied"
      : "locked";
  };
  const accept = (): boolean => {
    if (!proposal || empty) return false;
    const outcome = apply();
    if (outcome === "applied") {
      if (on) logProcess({ type: "assist", task: on.taskId, action: "accept" });
      resetPrompt();
    } else if (outcome === "opening" || outcome === "locked") setHeld(outcome);
    return outcome !== "none";
  };
  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  // An accepted result waits for the mask to open: tried again on every render until it has.
  useEffect(() => {
    if (held === "opening") acceptRef.current();
  });

  const disarm = () => {
    setOn(null);
    resetPrompt();
  };
  /** Sends `next`, opening another session first when the last one ended. */
  const prompted = (next: AssistPrompt, same: boolean) => {
    if (!on) return;
    if (!same) {
      // Another slice: the result shown for the last one goes.
      setProposal(null);
      setHeld(null);
    }
    setPrompt(next);
    const current = session.current;
    if (!current || current.session.status.kind === "ended") {
      const choice = (byTask.get(on.taskId) ?? []).find((p) => p.processor.id === on.processorId);
      if (!choice) return;
      open(choice);
    }
    send(next);
  };

  const layer: AssistLayer = {
    active:
      on && series ? { seriesId: series.id, color, box: session.current?.boxes ?? false } : null,
    points: prompt?.points ?? [],
    box: prompt?.box ?? null,
    click: (seriesId, index, axis, negative) => {
      if (!on || !series || seriesId !== series.id) return;
      const slice = index[axis];
      const same = prompt !== null && prompt.axis === axis && prompt.slice === slice;
      const point: AssistPoint = { index, axis, positive: !negative };
      prompted(
        {
          axis,
          slice,
          points: [...(same ? prompt.points : []), point],
          box: same ? prompt.box : null,
        },
        same,
      );
    },
    drag: (seriesId, from, to, axis) => {
      if (!on || !series || seriesId !== series.id) return;
      const slice = from[axis];
      const same = prompt !== null && prompt.axis === axis && prompt.slice === slice;
      prompted({ axis, slice, points: same ? prompt.points : [], box: { from, to, axis } }, same);
    },
  };

  return {
    layer,
    processorsFor: (taskId) => byTask.get(taskId) ?? [],
    offers: (taskId) => byTask.has(taskId) || visitorTasks.has(taskId),
    on,
    status,
    latency,
    pending: pendingId !== null || queued.current !== null,
    prompting: prompt !== null,
    proposal,
    result: proposal === null ? null : empty ? "empty" : (held ?? "preview"),
    error,
    arm: (taskId, labelId, processorId) => {
      if (visitorTasks.has(taskId)) {
        refuseVisitor(intl);
        return;
      }
      const choices = byTask.get(taskId) ?? [];
      const current = session.current;
      const choice =
        choices.find((p) => p.processor.id === (processorId ?? current?.processorId)) ?? choices[0];
      if (!choice || !series) return;
      const kind = labelmaps.tasks.has(taskId) ? "labelmap" : "polygon";
      const labels = labelsOf({ kind, taskId });
      const kept = on?.taskId === taskId ? on.labelId : undefined;
      const chosen =
        labels.find(({ id }) => id === labelId) ??
        labels.find(({ id }) => id === kept) ??
        labels[0];
      if (!chosen) return;
      labelmaps.disarm();
      shapes.disarm();
      if (
        !current ||
        current.processorId !== choice.processor.id ||
        current.session.status.kind === "ended"
      ) {
        open(choice);
      }
      if (on?.taskId !== taskId) resetPrompt();
      setOn({ taskId, labelId: chosen.id, kind, processorId: choice.processor.id });
    },
    disarm,
    setLabel: (labelId) => setOn((current) => current && { ...current, labelId }),
    accept,
    discard: () => {
      if (on && proposal) logProcess({ type: "assist", task: on.taskId, action: "discard" });
      resetPrompt();
    },
    cancel: () => {
      if (prompt !== null || proposal !== null) {
        if (on && proposal) logProcess({ type: "assist", task: on.taskId, action: "discard" });
        resetPrompt();
        return true;
      }
      if (on) {
        disarm();
        return true;
      }
      return false;
    },
    shownLabelmap,
    shownShape,
  };
}

/** The workspace's smart segment tool, for the task panel. */
export const AssistContext = createContext<WorkspaceAssist | null>(null);

export function useAssist(): WorkspaceAssist | null {
  return useContext(AssistContext);
}
