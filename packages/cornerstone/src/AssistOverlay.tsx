/**
 * Smart segment over a volume view (spec §12): while the workspace's smart segment tool is armed
 * for this series, the pointer places prompts instead of reaching Cornerstone's tools, the brush or
 * the shape tools: a click is a point inside the object, a right click (or Alt-click) a point
 * outside it, and a drag a box around it when the processor takes boxes, or the stroke the reader
 * picked (a scribble over the object, a lasso around it; with the right button or Alt, over or
 * around the background). The overlay converts the pointer into voxels of the series' canonical
 * geometry (the index axis across the view gives the slice) and draws the points and the box
 * placed on the slice on screen, and a stroke while it is drawn.
 *
 * Over a video's frames (the stack viewer, `frames`), it works when the tool is armed for frame
 * results: positions are pixels of the frame on screen, as `[x, y, frame]` (`x` the column, `y`
 * the row, the frame zero-based) across axis 2, and the points and box placed on that frame are
 * drawn.
 */
import { Enums, type Types } from "@cornerstonejs/core";
import { type AssistLayer, useAssistLayer } from "@yggdrasil/viewer-shell";
import { useEffect, useReducer, useRef, useState } from "react";
import { dot, indexToWorld, type Vec3, worldToIndex } from "./geometry.ts";
import type { ShapeView } from "./ShapeOverlay.tsx";
import { useTouchGuard } from "./touch.ts";

const vec = (p: Types.Point3 | readonly number[]): Vec3 => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];

/** A press that moves less than this many CSS pixels is a click, not a drag. */
export const DRAG_PIXELS = 5;

/** The index axis of `direction` (a geometry's) most nearly along `normal`. */
export function axisAcross(direction: readonly (readonly number[])[], normal: Vec3): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 2;
  let score = -1;
  for (const axis of [0, 1, 2] as const) {
    const d = direction[axis];
    const along = d ? Math.abs(dot(vec(d), normal)) : 0;
    if (along > score) [best, score] = [axis, along];
  }
  return best;
}

export function AssistOverlay({
  view,
  seriesId,
  frames = false,
}: {
  view: ShapeView | null;
  seriesId: string;
  /** Over a video's frames (the stack viewer): prompts on pixels of the frame on screen. */
  frames?: boolean;
}) {
  const layer = useAssistLayer();
  if (!layer || !view) return null;
  return <Assist layer={layer} view={view} seriesId={seriesId} frames={frames} />;
}

/** A pixel (column, row) of the frame on screen and its frame, or null off the image. */
function framePixel(view: ShapeView, world: Vec3, clamp: boolean): [number, number, number] | null {
  const image = view.image();
  if (!image) return null;
  const [x, y] = image.pixels.fromWorld(world).map(Math.round) as [number, number];
  const [width, height] = image.size ?? [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  if (clamp) {
    return [Math.min(width - 1, Math.max(0, x)), Math.min(height - 1, Math.max(0, y)), image.frame];
  }
  return x < 0 || y < 0 || x >= width || y >= height ? null : [x, y, image.frame];
}

interface Press {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly index: [number, number, number];
  readonly axis: 0 | 1 | 2;
  readonly negative: boolean;
  /** The stroke this press draws, if the reader picked one. */
  readonly stroke: "scribble" | "lasso" | null;
}

function Assist({
  layer,
  view,
  seriesId,
  frames,
}: {
  layer: AssistLayer;
  view: ShapeView;
  seriesId: string;
  frames: boolean;
}) {
  const element = view.viewport.element;
  const current = useRef(layer);
  current.current = layer;
  const on = () => {
    const active = current.current.active;
    return active?.seriesId === seriesId && (active.frames ?? false) === frames;
  };
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  /** The box being dragged, in the viewport's CSS pixels. */
  const [dragging, setDragging] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  /** The stroke being drawn, in the viewport's CSS pixels. */
  const [stroking, setStroking] = useState<{
    kind: "scribble" | "lasso";
    negative: boolean;
    points: string;
  } | null>(null);
  useTouchGuard(element, on);
  useEffect(() => {
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    element.addEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
    return () => {
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
      element.removeEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
    };
  }, [element]);
  useEffect(() => {
    let press: Press | null = null;
    let dragged = false;
    /** The voxels the stroke passed through, and its points on screen. */
    let path: [number, number, number][] = [];
    let drawn: string[] = [];
    /** The voxel under the pointer, clamped into the volume, on the pressed slice. */
    const voxelAt = (event: PointerEvent, clamp: Press | null) => {
      const box = element.getBoundingClientRect();
      const world = vec(
        view.viewport.canvasToWorld([event.clientX - box.left, event.clientY - box.top]),
      );
      if (frames) {
        const pixel = framePixel(view, world, clamp !== null);
        if (pixel && clamp) pixel[2] = clamp.index[2];
        return pixel;
      }
      const geometry = view.volume?.() ?? null;
      if (!geometry) return null;
      const index = worldToIndex(geometry, world).map(Math.round) as [number, number, number];
      if (!clamp) return index;
      for (const axis of [0, 1, 2] as const) {
        const size = geometry.dimensions[axis] ?? 1;
        index[axis] = Math.min(size - 1, Math.max(0, index[axis]));
      }
      index[clamp.axis] = clamp.index[clamp.axis];
      return index;
    };
    const down = (event: PointerEvent) => {
      if (!on() || (event.button !== 0 && event.button !== 2) || event.isPrimary === false) return;
      const geometry = frames ? null : (view.volume?.() ?? null);
      const normal = view.viewport.getCamera().viewPlaneNormal;
      if ((!frames && !geometry) || !normal) return;
      // Before Cornerstone's tools, the brush and the shape tools see it.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const index = voxelAt(event, null);
      if (!index) return;
      const inside =
        !geometry || index.every((n, axis) => n >= 0 && n < (geometry.dimensions[axis] ?? 0));
      if (!inside) return;
      const box = element.getBoundingClientRect();
      press = {
        pointerId: event.pointerId,
        x: event.clientX - box.left,
        y: event.clientY - box.top,
        index,
        axis: geometry ? axisAcross(geometry.direction, vec(normal)) : 2,
        negative: event.button === 2 || event.altKey || event.shiftKey,
        stroke: current.current.active?.stroke ?? null,
      };
      dragged = false;
      path = [index];
      drawn = [`${press.x},${press.y}`];
      if (press.stroke) {
        setStroking({ kind: press.stroke, negative: press.negative, points: drawn.join(" ") });
      }
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the page no longer tracks: its click still counts.
      }
    };
    const move = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) return;
      event.stopImmediatePropagation();
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      if (press.stroke) {
        const index = voxelAt(event, press);
        const last = path[path.length - 1];
        if (index && (!last || index.some((n, axis) => n !== last[axis]))) path.push(index);
        drawn.push(`${x},${y}`);
        setStroking({ kind: press.stroke, negative: press.negative, points: drawn.join(" ") });
        return;
      }
      if (press.negative || !current.current.active?.box) return;
      if (!dragged && Math.hypot(x - press.x, y - press.y) < DRAG_PIXELS) return;
      dragged = true;
      setDragging({ x0: press.x, y0: press.y, x1: x, y1: y });
    };
    const up = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) {
        if (on() && (event.button === 0 || event.button === 2)) event.stopImmediatePropagation();
        return;
      }
      event.stopImmediatePropagation();
      const started = press;
      press = null;
      setDragging(null);
      setStroking(null);
      if (!on()) return;
      if (started.stroke) {
        current.current.stroke(seriesId, path, started.axis, started.negative);
      } else if (dragged) {
        const end = voxelAt(event, started);
        if (end) current.current.drag(seriesId, started.index, end, started.axis);
      } else {
        current.current.click(seriesId, started.index, started.axis, started.negative);
      }
    };
    const cancel = (event: PointerEvent) => {
      if (press && event.pointerId === press.pointerId) {
        press = null;
        setDragging(null);
        setStroking(null);
      }
    };
    // The right button prompts: no context menu over the view while the tool is armed.
    const menu = (event: MouseEvent) => {
      if (on()) event.preventDefault();
    };
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointermove", move, { capture: true });
    element.addEventListener("pointerup", up, { capture: true });
    element.addEventListener("pointercancel", cancel, { capture: true });
    element.addEventListener("contextmenu", menu, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointermove", move, { capture: true });
      element.removeEventListener("pointerup", up, { capture: true });
      element.removeEventListener("pointercancel", cancel, { capture: true });
      element.removeEventListener("contextmenu", menu, { capture: true });
    };
  }, [element, view, seriesId, frames]);

  const active =
    layer.active?.seriesId === seriesId && (layer.active.frames ?? false) === frames
      ? layer.active
      : null;
  const geometry = active && !frames ? (view.volume?.() ?? null) : null;
  const normal = active ? view.viewport.getCamera().viewPlaneNormal : undefined;
  const focal = active ? view.viewport.getCamera().focalPoint : undefined;
  const marks: { x: number; y: number; positive: boolean; key: string }[] = [];
  let outline: string | null = null;
  const image = active && frames ? view.image() : null;
  if (image) {
    // A video's frame: the points and the box placed on the frame on screen.
    const toCanvas = (x: number, y: number) => {
      const world = image.pixels.toWorld([x, y]);
      return view.viewport.worldToCanvas([world[0], world[1], world[2]]);
    };
    for (const [order, point] of layer.points.entries()) {
      if (point.index[2] !== image.frame) continue;
      const [x, y] = toCanvas(point.index[0], point.index[1]);
      marks.push({ x, y, positive: point.positive, key: `${order}:${point.index.join(",")}` });
    }
    const box = layer.box;
    if (box && box.from[2] === image.frame) {
      const [x0, x1] = [box.from[0], box.to[0]];
      const [y0, y1] = [box.from[1], box.to[1]];
      outline = [toCanvas(x0, y0), toCanvas(x1, y0), toCanvas(x1, y1), toCanvas(x0, y1)]
        .map(([x, y]) => `${x},${y}`)
        .join(" ");
    }
  }
  if (active && geometry && normal && focal) {
    const axis = axisAcross(geometry.direction, vec(normal));
    const slice = Math.round(worldToIndex(geometry, vec(focal))[axis] ?? Number.NaN);
    const toCanvas = (index: readonly number[]) => {
      const world = indexToWorld(geometry, vec(index));
      return view.viewport.worldToCanvas([world[0], world[1], world[2]]);
    };
    for (const [order, point] of layer.points.entries()) {
      if (point.axis !== axis || point.index[axis] !== slice) continue;
      const [x, y] = toCanvas(point.index);
      // The same voxel can be clicked twice: the order keeps the keys apart.
      marks.push({ x, y, positive: point.positive, key: `${order}:${point.index.join(",")}` });
    }
    const box = layer.box;
    if (box && box.axis === axis && box.from[axis] === slice) {
      const [u, v] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
      const corner = (a: readonly number[], b: readonly number[]) => {
        const index = [...box.from];
        index[u] = a[u] ?? 0;
        index[v] = b[v] ?? 0;
        return toCanvas(index);
      };
      outline = [
        corner(box.from, box.from),
        corner(box.to, box.from),
        corner(box.to, box.to),
        corner(box.from, box.to),
      ]
        .map(([x, y]) => `${x},${y}`)
        .join(" ");
    }
  }
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full overflow-hidden"
      data-guide="assist-overlay"
      data-active={active ? true : undefined}
      data-view={view.name}
    >
      {outline && (
        <polygon
          points={outline}
          fill="none"
          stroke={active?.color ?? "#ffffff"}
          strokeWidth={1.5}
          strokeDasharray="4 3"
          data-guide="assist-box"
        />
      )}
      {dragging && (
        <rect
          x={Math.min(dragging.x0, dragging.x1)}
          y={Math.min(dragging.y0, dragging.y1)}
          width={Math.abs(dragging.x1 - dragging.x0)}
          height={Math.abs(dragging.y1 - dragging.y0)}
          fill="none"
          stroke={active?.color ?? "#ffffff"}
          strokeWidth={1.5}
          data-guide="assist-dragging"
        />
      )}
      {stroking && (
        <polyline
          points={stroking.points}
          fill={stroking.kind === "lasso" ? (active?.color ?? "#ffffff") : "none"}
          fillOpacity={stroking.kind === "lasso" ? 0.15 : undefined}
          stroke={stroking.negative ? "#000000" : (active?.color ?? "#ffffff")}
          strokeWidth={stroking.kind === "scribble" ? 3 : 1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          data-guide="assist-stroke"
          data-kind={stroking.kind}
        />
      )}
      {marks.map((mark) => (
        <g key={mark.key} data-guide="assist-point" data-positive={mark.positive}>
          <circle
            cx={mark.x}
            cy={mark.y}
            r={6}
            fill={mark.positive ? (active?.color ?? "#ffffff") : "#000000"}
            stroke="#ffffff"
            strokeWidth={1.5}
          />
          {!mark.positive && (
            <line
              x1={mark.x - 3}
              y1={mark.y}
              x2={mark.x + 3}
              y2={mark.y}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          )}
        </g>
      ))}
    </svg>
  );
}
