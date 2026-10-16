/**
 * AI assist (WP-86, spec §12): an interactive processor answers the reader while they work. On a
 * labelmap or polygon task of the open series bound to an interactive processor's output, the
 * reader opens a session (a job of that processor on the series: its keys granted, its
 * statement signed), clicks points on a slice (Shift-click: outside the object) and gets a mask
 * of that slice back, shown as a proposal. Keeping it paints it on the reader's mask with the
 * chosen label (labelmap tasks) or adds its outline as a polygon of the reader's (polygon tasks),
 * one undoable change that autosaves like every other; discarding drops it.
 *
 * The session ends when the reader stops it, leaves the series or the workspace, locks or signs
 * out, and on the server's side after the idle time. Its prompts and masks are sealed in the
 * crypto worker (`processors/session.ts`); a mask lives only in page memory until it is kept.
 */
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { indexToWorld } from "@yggdrasil/cornerstone/geometry";
import type { Manifest, ProcessorDescriptor, Selector, VolumeGeometry } from "@yggdrasil/specs";
import {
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
import type { Project } from "../projects/data.ts";
import type { WorkspaceLabelmaps } from "./labelmaps.ts";
import { maskOutline } from "./outline.ts";
import type { WorkspaceShapes } from "./shapes.ts";

const keepMessage = defineMessage<{ label: string }>({
  id: "assist.undo.keep",
  defaultMessage: "AI assist {label}",
});

/** An interactive processor a task can use: registered, verified, bound to the task. */
export interface AssistProcessor {
  readonly processor: Processor;
  readonly descriptor: ProcessorDescriptor;
}

/** What the reader gets AI assist for: a task, one of its labels, and how a result is kept. */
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

export interface WorkspaceAssist {
  /** For the viewers: where clicks prompt, and the points placed. */
  readonly layer: AssistLayer;
  /** The interactive processors task `taskId` can use on the open series (none: no assist). */
  processorsFor(taskId: string): readonly AssistProcessor[];
  /** The task AI assist works for, while a session is open. */
  readonly on: AssistTask | null;
  /** Whether clicks prompt now (the brush and the drawing tools put down). */
  readonly clicking: boolean;
  readonly status: SessionStatus | null;
  /** How long the last result took, in milliseconds. */
  readonly latency: number | null;
  /** A prompt waits for its result. */
  readonly pending: boolean;
  readonly proposal: AssistProposal | null;
  /** What the processor could not answer, in its words. */
  readonly error: string | null;
  start(task: Omit<AssistTask, "kind">): void;
  /** Clicks prompt again (after the brush or a drawing tool took them). */
  resume(): void;
  setLabel(labelId: string): void;
  stop(): void;
  keep(): boolean;
  discard(): void;
  /** The proposal, as the labelmap layer shows it (labelmap tasks). */
  readonly shownLabelmap: ShownLabelmap | null;
  /** The proposal's outline, as the shape layer shows it (polygon tasks). */
  readonly shownShape: Shape | null;
}

export interface AssistOptions {
  readonly project: Project;
  readonly manifest: Manifest | undefined;
  /** The open series: its ID and modality plugin. */
  readonly series: { readonly id: string; readonly plugin: string } | undefined;
  readonly labelmaps: WorkspaceLabelmaps;
  readonly shapes: WorkspaceShapes;
  /** The reader may write (annotate mode, not review). */
  readonly canWrite: boolean;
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
 * The project's processors and the descriptors that verified against what the admin signed
 * (WP-48): only those may run. `verifiedKey` changes when the verified set does.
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
}: AssistOptions): WorkspaceAssist {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const canRun =
    canWrite &&
    project.status === "active" &&
    !!project.membership?.permissions.includes("jobs.run");
  const { processors, verified, verifiedKey } = useVerifiedProcessors(project.id, canRun);
  const byTask = useMemo(
    () =>
      canRun
        ? interactiveByTask(processors, manifest, verified, series?.plugin, "segment")
        : new Map<string, AssistProcessor[]>(),
    [canRun, processors, manifest, verifiedKey, series?.plugin],
  );

  const [on, setOn] = useState<AssistTask | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [clicking, setClicking] = useState(false);
  const [points, setPoints] = useState<readonly AssistPoint[]>([]);
  const [proposal, setProposal] = useState<AssistProposal | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<InteractiveSession | null>(null);
  const nextId = useRef(1);
  const sentAt = useRef(new Map<number, number>());

  const reset = () => {
    setPoints([]);
    setProposal(null);
    setPendingId(null);
    setError(null);
    sentAt.current.clear();
  };
  const stop = () => {
    session.current?.close();
    session.current = null;
    setOn(null);
    setStatus(null);
    setClicking(false);
    setLatency(null);
    reset();
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // The session ends with the workspace, another series, and before the keys lock.
  useEffect(() => () => stopRef.current(), []);
  const seriesId = series?.id;
  // Another series ends the session.
  useEffect(() => {
    stopRef.current();
  }, [seriesId]);
  // Review mode, or a reader who may no longer run processors, ends it too.
  useEffect(() => {
    if (!canRun) stopRef.current();
  }, [canRun]);
  useEffect(
    () =>
      beforeLock(async () => {
        stopRef.current();
      }),
    [],
  );

  // The brush or a drawing tool takes the clicks back.
  const toolArmed = labelmaps.tool !== null || shapes.tool !== null;
  useEffect(() => {
    if (toolArmed) setClicking(false);
  }, [toolArmed]);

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
      if (started !== undefined) setLatency(Math.round(performance.now() - started));
      setPendingId(null);
      setError(null);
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

  const geometry = series ? labelmaps.geometryOf({ kind: "series", id: series.id }) : undefined;
  const entryOf = (task: AssistTask | null) => {
    if (!task) return undefined;
    return task.kind === "labelmap"
      ? labelmaps.tasks.get(task.taskId)?.labels.find(({ id }) => id === task.labelId)
      : shapes.tasks.get(task.taskId)?.labels.find(({ id }) => id === task.labelId);
  };
  const label = entryOf(on);
  const labelName = label ? (typeof label.name === "string" ? label.name : "…") : "";
  const color = label?.color ?? "#ffffff";

  // The proposal over the volume: one scratch mask per session, its last slice cleared.
  const scratch = useRef<{ labelmap: Labelmap; painted: number[] } | null>(null);
  const shownLabelmap = useMemo((): ShownLabelmap | null => {
    if (on?.kind !== "labelmap" || !series || !geometry) {
      scratch.current = null;
      return null;
    }
    const entry = labelmaps.tasks.get(on.taskId);
    let held = scratch.current;
    if (!held || held.labelmap.geometry !== geometry) {
      held = { labelmap: Labelmap.empty(geometry), painted: [] };
      scratch.current = held;
    }
    const { labelmap } = held;
    for (const index of held.painted) labelmap.voxels[index] = 0;
    held.painted = proposal ? proposalVoxels(proposal, geometry) : [];
    for (const index of held.painted) labelmap.voxels[index] = 1;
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

  const ready = status?.kind === "ready";
  const layer: AssistLayer = {
    active: on && series && clicking && ready ? { seriesId: series.id, color } : null,
    points,
    click: (seriesId, index, axis, negative) => {
      const current = session.current;
      if (!current || !series || seriesId !== series.id || !on) return;
      const slice = index[axis];
      const same =
        points.length > 0 && points.every((p) => p.axis === axis && p.index[axis] === slice);
      const next = [...(same ? points : []), { index, axis, positive: !negative }];
      setPoints(next);
      if (!same) setProposal(null);
      const [u, v] = planeAxes(axis);
      const id = nextId.current++;
      sentAt.current.set(id, performance.now());
      setPendingId(id);
      void current
        .send({
          header: {
            type: "prompt",
            id,
            axis,
            slice,
            points: next.map((p) => ({ x: p.index[u], y: p.index[v], positive: p.positive })),
          },
          body: new Uint8Array(),
        })
        .then((sent) => {
          if (!sent) setPendingId(null);
        });
    },
  };

  return {
    layer,
    processorsFor: (taskId) => byTask.get(taskId) ?? [],
    on,
    clicking,
    status,
    latency,
    pending: pendingId !== null,
    proposal,
    error,
    start: ({ taskId, labelId, processorId }) => {
      const choice = (byTask.get(taskId) ?? []).find((p) => p.processor.id === processorId);
      if (!choice || !series) return;
      const kind = labelmaps.tasks.has(taskId) ? "labelmap" : "polygon";
      stop();
      labelmaps.disarm();
      shapes.disarm();
      const opened = new InteractiveSession(
        queryClient,
        project.id,
        choice.processor,
        { kind: "series", id: series.id },
        {
          status: (next) => {
            if (session.current !== opened) return;
            setStatus(next);
          },
          message: (message) => {
            if (session.current === opened) onMessage(message);
          },
        },
      );
      session.current = opened;
      nextId.current = 1;
      setOn({ taskId, labelId, kind, processorId });
      setStatus(opened.status);
      setClicking(true);
      opened.start({}).catch(() => {});
    },
    resume: () => {
      if (!on) return;
      labelmaps.disarm();
      shapes.disarm();
      setClicking(true);
    },
    setLabel: (labelId) => setOn((current) => current && { ...current, labelId }),
    stop,
    keep: () => {
      if (!on || !proposal || !geometry || !series) return false;
      let kept = false;
      if (on.kind === "labelmap") {
        kept = labelmaps.paint(
          on.taskId,
          on.labelId,
          proposalVoxels(proposal, geometry),
          intl.formatMessage(keepMessage, { label: labelName }),
        );
      } else {
        const selector = proposalSelector(proposal, geometry);
        kept =
          selector !== null &&
          shapes.addShape(on.taskId, on.labelId, { kind: "series", id: series.id }, selector);
      }
      if (kept) reset();
      return kept;
    },
    discard: reset,
    shownLabelmap,
    shownShape,
  };
}

/** The workspace's AI assist, for the task panel. */
export const AssistContext = createContext<WorkspaceAssist | null>(null);

export function useAssist(): WorkspaceAssist | null {
  return useContext(AssistContext);
}
