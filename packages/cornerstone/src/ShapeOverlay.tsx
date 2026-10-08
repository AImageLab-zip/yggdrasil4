/**
 * Shapes over one view (spec §6, §12): the workspace's geometry annotations drawn as an SVG layer
 * on the viewport, and the drawing tools. With a tool armed, the primary button draws (a point is
 * a click, a box a drag or two clicks on opposite corners, a polygon clicks closed on its first
 * vertex, a double click or Enter);
 * without one, the reader drags a shape's handles or body to edit it. The workspace saves, undoes
 * and deletes; this layer converts between the screen and selectors (`shapes.ts`).
 *
 * A shape in progress (a polygon's vertices, a box's first corner) is the workspace's too
 * (`ShapeLayer.sketches`), kept on the device like a finished one (WP-52): it survives tool and
 * label changes, other items, reloads and the keys locking, and arming its task again continues
 * it. A move or reshape in progress is committed when the pointer is cancelled or the page is
 * hidden.
 *
 * The layer is ours rather than Cornerstone's annotation tools: those keep one global state per
 * frame of reference (a shape drawn on one MR sequence would show on the others), compute
 * statistics on every change, and tie contours to segmentations. Here a selector maps to the
 * screen through the viewport's own `worldToCanvas`, and nothing but the workspace holds shapes.
 */
import { Enums, type Types } from "@cornerstonejs/core";
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import type { Selector, Target } from "@yggdrasil/specs";
import {
  type Shape,
  type ShapeLayer,
  type ShapeSketch,
  useShapeLayer,
  useShortcut,
} from "@yggdrasil/viewer-shell";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { defineMessages, useIntl } from "react-intl";
import { add, dot, norm, scaled, sub, type Vec3 } from "./geometry.ts";
import {
  boxesAligned,
  type DrawSpace,
  drawBox,
  drawPoint,
  drawPolygon,
  type PixelFrame,
  type ViewPlane,
  type ViewShape,
  viewShape,
} from "./shapes.ts";

const messages = defineMessages({
  group: { id: "shapes.group", defaultMessage: "Drawing" },
  finish: { id: "shapes.finish", defaultMessage: "Close the polygon" },
  cancel: {
    id: "shapes.cancel",
    defaultMessage: "Cancel the shape in progress, put the tool down, or deselect",
  },
  delete: { id: "shapes.delete", defaultMessage: "Delete the selected shape" },
  back: {
    id: "shapes.back",
    defaultMessage: "Remove the last vertex, or delete the selected shape",
  },
  noBoxes: {
    id: "shapes.noBoxes",
    defaultMessage: "Boxes follow the image or patient axes, and this view is turned off them.",
  },
  imageOnly: {
    id: "shapes.imageOnly",
    defaultMessage: "This task is drawn on single images: use the stack layout.",
  },
  noSpace: {
    id: "shapes.noSpace",
    defaultMessage:
      "This series has several images without patient coordinates: its shapes cannot be placed.",
  },
});

/** Within this many CSS pixels, a press closes a polygon on its first vertex. */
const CLOSE_PX = 8;
/** A drag shorter than this is a click. */
const DRAG_PX = 3;

/** The image a stack view shows, with its pixel frame. */
export interface ViewImage {
  readonly assetId: string;
  readonly frame: number;
  readonly pixels: PixelFrame;
  /** Its columns and rows. */
  readonly size?: readonly [number, number];
}

/** What the overlay uses of a Cornerstone viewport, stack or volume. */
export interface ViewportLike {
  readonly element: HTMLDivElement;
  getCamera(): Types.ICamera;
  canvasToWorld(canvas: Types.Point2): Types.Point3;
  worldToCanvas(world: Types.Point3): Types.Point2;
}

/** What the overlay needs from one view. */
export interface ShapeView {
  /** Identifies the view in tests (`axial`, `stack`, …). */
  readonly name: string;
  readonly viewport: ViewportLike;
  /** The image on screen (stack views); volume views have none. */
  readonly image: () => ViewImage | null;
  /** Half the slice spacing along the view's normal (mm, world units). */
  readonly half: () => number;
  /** Whether world space here is the patient's (LPS millimetres). */
  readonly patient: boolean;
}

/** The shape key handlers of one viewer: Enter, Escape and the delete keys. */
export interface DraftHandle {
  drafting(): boolean;
  finish(): void;
  cancel(): void;
  back(): void;
}

/** The overlays of one viewer, so its keys reach the one with a shape in progress. */
export class Drafts {
  private readonly handles = new Set<DraftHandle>();

  join(handle: DraftHandle): () => void {
    this.handles.add(handle);
    return () => this.handles.delete(handle);
  }

  active(): DraftHandle | undefined {
    return [...this.handles].find((handle) => handle.drafting());
  }
}

/** Shapes whose target is the series or one of its assets. */
export function seriesShapes(
  shapes: readonly Shape[],
  seriesId: string,
  assets: readonly ViewerAsset[],
): Shape[] {
  const ids = new Set(assets.map(({ id }) => id));
  return shapes.filter(
    ({ target }) =>
      (target.kind === "series" && target.id === seriesId) ||
      (target.kind === "asset" && ids.has(target.id)),
  );
}

const vec = (p: Types.Point3 | readonly number[]): Vec3 => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];

/** The view's plane and screen axes, from the camera and the canvas. */
function planeOf(view: ShapeView): ViewPlane | undefined {
  const { viewport } = view;
  const camera = viewport.getCamera();
  if (!camera.focalPoint || !camera.viewPlaneNormal) return undefined;
  const origin = vec(viewport.canvasToWorld([0, 0]));
  const right = sub(vec(viewport.canvasToWorld([1, 0])), origin);
  const down = sub(vec(viewport.canvasToWorld([0, 1])), origin);
  if (norm(right) === 0 || norm(down) === 0) return undefined;
  return {
    origin: vec(camera.focalPoint),
    normal: vec(camera.viewPlaneNormal),
    right: scaled(right, 1 / norm(right)),
    up: scaled(down, -1 / norm(down)),
    half: view.half(),
  };
}

interface Visible {
  readonly shape: Shape;
  readonly view: ViewShape;
}

type Draft =
  | {
      readonly kind: "box";
      readonly from: Vec3;
      readonly to: Vec3;
      /** Started by a click: the next click sets the opposite corner (no drag needed). */
      readonly pending?: boolean;
    }
  | { readonly kind: "polygon"; readonly vertices: readonly Vec3[]; readonly hover?: Vec3 };

interface Drag {
  readonly key: string;
  readonly view: ViewShape;
  /** The handle dragged; the whole shape when undefined. */
  readonly handle?: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly start: readonly [number, number];
  readonly moved: boolean;
}

/** Where the armed tool draws in this view, or why it cannot. */
type Drawing =
  | { readonly ok: true; readonly target: Target; readonly space: DrawSpace }
  | { readonly ok: false; readonly reason: keyof typeof messages };

function drawingIn(
  layer: ShapeLayer,
  view: ShapeView,
  plane: ViewPlane,
  seriesId: string,
  assets: readonly ViewerAsset[],
): Drawing | null {
  const { tool } = layer;
  if (!tool || layer.series !== seriesId) return null;
  const image = view.image();
  let drawing: Drawing;
  if (tool.level === "asset") {
    drawing = image
      ? {
          ok: true,
          target: { kind: "asset", id: image.assetId },
          space: { space: "pixel", frame: image.frame, pixels: image.pixels },
        }
      : { ok: false, reason: "imageOnly" };
  } else if (view.patient) {
    drawing = {
      ok: true,
      target: { kind: "series", id: seriesId },
      space: { space: "patient-LPS", frameOfReference: "series" },
    };
  } else if (image && assets.length === 1 && (assets[0]?.meta.dicom?.frames ?? 1) <= 1) {
    drawing = {
      ok: true,
      target: { kind: "series", id: seriesId },
      space: { space: "pixel", frame: 0, pixels: image.pixels },
    };
  } else {
    drawing = { ok: false, reason: "noSpace" };
  }
  if (drawing.ok && tool.geometry === "Box" && !boxesAligned(drawing.space, plane)) {
    return { ok: false, reason: "noBoxes" };
  }
  return drawing;
}

/** Whether a shape in progress lies in this view: on its series or image, in the view's plane. */
function sketchShown(
  sketch: ShapeSketch,
  plane: ViewPlane,
  seriesId: string,
  image: ViewImage | null,
): boolean {
  const { target } = sketch;
  if (target.kind === "series" ? target.id !== seriesId : target.id !== image?.assetId) {
    return false;
  }
  const tolerance = Math.max(plane.half, 0.5);
  return sketch.points.every(
    (point) => Math.abs(dot(sub(vec(point), plane.origin), plane.normal)) <= tolerance,
  );
}

/** The pixel frame a shape's pixel selector needs in this view, if its image is on screen. */
function pixelsFor(shape: Shape, image: ViewImage | null, assets: readonly ViewerAsset[]) {
  if (shape.selector.space !== "pixel" || !image) return null;
  const frame = shape.selector.frame ?? 0;
  if (frame !== image.frame) return null;
  const { target } = shape;
  if (target.kind === "asset") return target.id === image.assetId ? image.pixels : null;
  return assets.length === 1 && assets[0]?.id === image.assetId ? image.pixels : null;
}

export function ShapeOverlay({
  view,
  seriesId,
  assets,
  drafts,
}: {
  view: ShapeView | null;
  seriesId: string;
  assets: readonly ViewerAsset[];
  drafts: Drafts;
}) {
  const layer = useShapeLayer();
  if (!layer || !view) return null;
  return <Overlay layer={layer} view={view} seriesId={seriesId} assets={assets} drafts={drafts} />;
}

function Overlay({
  layer,
  view,
  seriesId,
  assets,
  drafts,
}: {
  layer: ShapeLayer;
  view: ShapeView;
  seriesId: string;
  assets: readonly ViewerAsset[];
  drafts: Drafts;
}) {
  const intl = useIntl();
  const [, setTick] = useState(0);
  // A box being dragged out, and where the pointer is: the rest of a shape in progress is the
  // workspace's (`layer.sketches`).
  const [boxDrag, setBoxDrag] = useState<{ from: Vec3; to: Vec3 } | null>(null);
  const [hover, setHover] = useState<Vec3 | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const element = view.viewport.element;

  // Redraw whenever the viewport does: the camera, the slice or the image changed.
  useEffect(() => {
    const redraw = () => setTick((tick) => tick + 1);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    return () => element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
  }, [element]);

  const plane = planeOf(view);
  const image = view.image();
  const drawing = plane ? drawingIn(layer, view, plane, seriesId, assets) : null;
  const armed = drawing?.ok ? drawing : null;
  // The armed task's shape in progress here, which presses continue.
  const active =
    armed && layer.tool
      ? layer.sketches.find(
          (sketch) => sketch.taskId === layer.tool?.taskId && sketch.target.id === armed.target.id,
        )
      : undefined;
  const first = active?.points[0];
  const draft: Draft | null = boxDrag
    ? { kind: "box", from: boxDrag.from, to: boxDrag.to }
    : active?.geometry === "Box" && first
      ? { kind: "box", from: vec(first), to: hover ?? vec(first), pending: true }
      : active?.geometry === "Polygon"
        ? { kind: "polygon", vertices: active.points.map(vec), hover: hover ?? undefined }
        : null;

  const visible: Visible[] = [];
  if (plane) {
    for (const shape of seriesShapes(layer.shapes, seriesId, assets)) {
      const selector = drag?.key === shape.key ? (dragged(drag) ?? shape.selector) : shape.selector;
      const shown = viewShape(selector, plane, pixelsFor(shape, image, assets));
      if (shown) visible.push({ shape, view: shown });
    }
  }

  const canvasPoint = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = element.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  const worldAt = (event: { clientX: number; clientY: number }): Vec3 =>
    vec(view.viewport.canvasToWorld(canvasPoint(event)));
  const toCanvas = (world: Vec3): [number, number] => {
    const [x = 0, y = 0] = view.viewport.worldToCanvas([...world] as Types.Point3);
    return [x, y];
  };

  // The latest values for the native listeners below.
  const current = useRef({ armed, draft, layer, toCanvas, worldAt });
  current.current = { armed, draft, layer, toCanvas, worldAt };

  const finishPolygon = (vertices: readonly Vec3[]) => {
    const { armed: now, layer: shapes } = current.current;
    if (!now || vertices.length < 3) return;
    setHover(null);
    shapes.add(now.target, drawPolygon(now.space, vertices));
  };

  useEffect(
    () =>
      drafts.join({
        drafting: () => current.current.draft !== null,
        finish: () => {
          const now = current.current.draft;
          if (now?.kind === "polygon") finishPolygon(now.vertices);
        },
        cancel: () => {
          const { armed: now, draft: inProgress, layer: shapes } = current.current;
          setBoxDrag(null);
          setHover(null);
          if (now && inProgress) {
            shapes.sketch(now.target, inProgress.kind === "box" ? "Box" : "Polygon", null);
          }
        },
        back: () => {
          const { armed: now, draft: inProgress, layer: shapes } = current.current;
          if (!now || inProgress?.kind !== "polygon") return;
          shapes.sketch(now.target, "Polygon", inProgress.vertices.slice(0, -1));
        },
      }),
    [drafts],
  );

  // Drawing takes the primary button before Cornerstone's tools see it; the other buttons and
  // the wheel stay theirs, so the reader can pan, zoom and scroll while drawing.
  useEffect(() => {
    let pressed: { start: [number, number]; from: Vec3 } | null = null;
    const down = (event: PointerEvent) => {
      const { armed: now, draft: inProgress, layer: shapes, toCanvas: project } = current.current;
      if (event.button !== 0) return;
      if (!now) {
        if (shapes.selected !== null) shapes.select(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      element.setPointerCapture?.(event.pointerId);
      const world = current.current.worldAt(event);
      const start = canvasPoint(event);
      const { geometry } = shapes.tool ?? {};
      if (geometry === "Box" && inProgress?.kind === "box" && inProgress.pending) {
        // The second click of a box drawn without dragging: its opposite corner.
        const [x, y] = project(inProgress.from);
        const plane = planeOf(view);
        if (Math.hypot(x - start[0], y - start[1]) < DRAG_PX || !plane) return;
        setHover(null);
        shapes.add(now.target, drawBox(now.space, plane, inProgress.from, world));
        return;
      }
      if (geometry === "Polygon") {
        const vertices = inProgress?.kind === "polygon" ? inProgress.vertices : [];
        const first = vertices[0];
        const near = (point: Vec3 | undefined, px: number) => {
          if (!point) return false;
          const [x, y] = project(point);
          return Math.hypot(x - start[0], y - start[1]) <= px;
        };
        if (vertices.length >= 3 && near(first, CLOSE_PX)) {
          finishPolygon(vertices);
          return;
        }
        if (near(vertices.at(-1), DRAG_PX)) return;
        shapes.sketch(now.target, "Polygon", [...vertices, world]);
        return;
      }
      pressed = { start, from: world };
      if (geometry === "Box") setBoxDrag({ from: world, to: world });
    };
    const move = (event: PointerEvent) => {
      const { draft: inProgress } = current.current;
      if (inProgress?.kind === "box" && pressed) {
        setBoxDrag({ from: inProgress.from, to: current.current.worldAt(event) });
      } else if (inProgress) {
        setHover(current.current.worldAt(event));
      }
    };
    const up = (event: PointerEvent) => {
      const { armed: now, layer: shapes } = current.current;
      if (!pressed || event.button !== 0) return;
      const { start, from } = pressed;
      pressed = null;
      if (!now) return;
      event.stopPropagation();
      const end = canvasPoint(event);
      const far = Math.hypot(end[0] - start[0], end[1] - start[1]) >= DRAG_PX;
      if (shapes.tool?.geometry === "Point") {
        shapes.add(now.target, drawPoint(now.space, from));
      } else if (shapes.tool?.geometry === "Box") {
        const plane = planeOf(view);
        setBoxDrag(null);
        if (!far) {
          // A click starts a box whose opposite corner the next click sets (WCAG 2.5.7).
          shapes.sketch(now.target, "Box", [from]);
          return;
        }
        if (plane)
          shapes.add(now.target, drawBox(now.space, plane, from, current.current.worldAt(event)));
      }
    };
    // A double click closes a polygon (its first press added the last vertex).
    const double = () => {
      const { draft: inProgress } = current.current;
      if (inProgress?.kind === "polygon" && inProgress.vertices.length >= 3) {
        finishPolygon(inProgress.vertices);
      }
    };
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up, { capture: true });
    element.addEventListener("dblclick", double);
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up, { capture: true });
      element.removeEventListener("dblclick", double);
    };
  }, [element, view]);

  // A tool disarmed or changed ends a drag; a shape in progress stays the workspace's.
  const toolKey = layer.tool ? `${layer.tool.taskId}|${layer.tool.labelId}` : "";
  useEffect(() => {
    setBoxDrag(null);
    setHover(null);
  }, [toolKey]);

  /** Starts dragging a shape, or one of its handles. */
  const press = (item: Visible, handle: number | undefined) => (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    layer.select(item.shape.key);
    if (!item.shape.editable) return;
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    const world = worldAt(event);
    setDrag({
      key: item.shape.key,
      view: item.view,
      handle,
      from: world,
      to: world,
      start: canvasPoint(event),
      moved: false,
    });
  };
  const dragMove = (event: React.PointerEvent) => {
    if (!drag) return;
    const point = canvasPoint(event);
    const moved =
      drag.moved || Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) >= DRAG_PX;
    setDrag({ ...drag, to: worldAt(event), moved });
  };
  const dragEnd = () => {
    if (!drag) return;
    setDrag(null);
    const selector = dragged(drag);
    if (drag.moved && selector) layer.change(drag.key, selector);
  };
  // A move or reshape in progress is kept when the page is hidden or goes away.
  const ending = useRef(dragEnd);
  ending.current = dragEnd;
  useEffect(() => {
    const end = () => ending.current();
    const hidden = () => {
      if (document.visibilityState === "hidden") end();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", end);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", end);
    };
  }, []);

  const points = (ring: readonly Vec3[]) => ring.map((p) => toCanvas(p).join(",")).join(" ");
  const testing = globalThis.__yggViewers !== undefined;
  /** A shape in progress as drawn: a box's outline, a polygon's path and vertices. */
  const previewOf = (shape: Draft, color: string): ReactNode => {
    if (shape.kind === "box") {
      if (!plane) return null;
      const corners = boxCorners(shape.from, shape.to, plane);
      return <polygon points={points(corners)} fill="none" stroke={color} strokeDasharray="4 3" />;
    }
    const path = shape.hover ? [...shape.vertices, shape.hover] : shape.vertices;
    return (
      <>
        <polyline points={points(path)} fill="none" stroke={color} strokeWidth={1.5} />
        {shape.vertices.map((vertex, i) => {
          const [x, y] = toCanvas(vertex);
          return <circle key={i} cx={x} cy={y} r={3} fill={color} />;
        })}
      </>
    );
  };
  // Shapes in progress here: the armed task's with the pointer, the others as they were left.
  const sketches = plane
    ? layer.sketches.filter((sketch) => sketchShown(sketch, plane, seriesId, image))
    : [];
  const preview: ReactNode = (
    <>
      {boxDrag && previewOf(draft as Draft, layer.tool?.color ?? "#ffffff")}
      {sketches.map((sketch) => {
        const own = sketch === active && !boxDrag;
        const shape: Draft =
          own && draft
            ? draft
            : sketch.geometry === "Box"
              ? {
                  kind: "box",
                  from: vec(sketch.points[0] ?? [0, 0, 0]),
                  to: vec(sketch.points[0] ?? [0, 0, 0]),
                  pending: true,
                }
              : { kind: "polygon", vertices: sketch.points.map(vec) };
        return (
          <g
            key={sketch.key}
            data-guide="shape-sketch"
            data-task={sketch.taskId}
            data-points={sketch.points.map((point) => toCanvas(vec(point)).join(",")).join(" ")}
            opacity={own ? 1 : 0.7}
          >
            <title>{sketch.label}</title>
            {previewOf(shape, sketch.color)}
            {sketch.geometry === "Box" && (
              <circle
                cx={toCanvas(vec(sketch.points[0] ?? [0, 0, 0]))[0]}
                cy={toCanvas(vec(sketch.points[0] ?? [0, 0, 0]))[1]}
                r={3}
                fill={sketch.color}
              />
            )}
          </g>
        );
      })}
    </>
  );

  return (
    <>
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
        data-guide="shape-overlay"
        data-view={view.name}
        onPointerMove={dragMove}
        onPointerUp={dragEnd}
        // A cancelled pointer (a stylus lifted out of range, a system gesture) keeps the edit.
        onPointerCancel={dragEnd}
      >
        {visible.map((item) => {
          const { shape } = item;
          const selected = layer.selected === shape.key;
          // With a tool armed, presses draw; only the selected shape's handles stay live.
          const live = shape.editable && !armed;
          const width = selected ? 2.5 : 1.5;
          const dash = shape.own ? undefined : "5 3";
          const ring = item.view.rings[0] ?? [];
          return (
            <g
              key={shape.key}
              data-guide="shape"
              data-key={shape.key}
              data-task={shape.taskId}
              data-geometry={item.view.geometry}
              data-label={shape.label}
              data-selected={selected || undefined}
              data-pending={shape.pending || undefined}
              data-points={item.view.handles.map((p) => toCanvas(p).join(",")).join(" ")}
              data-selector={testing ? JSON.stringify(shape.selector) : undefined}
            >
              <title>{shape.label}</title>
              {item.view.geometry === "Point" ? (
                <circle
                  cx={toCanvas(ring[0] ?? [0, 0, 0])[0]}
                  cy={toCanvas(ring[0] ?? [0, 0, 0])[1]}
                  r={selected ? 6 : 5}
                  fill={shape.color}
                  fillOpacity={0.45}
                  stroke={shape.color}
                  strokeWidth={width}
                  strokeDasharray={dash}
                  style={{ pointerEvents: live ? "visiblePainted" : "none", cursor: "move" }}
                  onPointerDown={press(item, undefined)}
                />
              ) : (
                item.view.rings.map((points_, i) => (
                  <polygon
                    key={i}
                    points={points(points_)}
                    fill={shape.color}
                    fillOpacity={selected ? 0.18 : 0.08}
                    stroke={shape.color}
                    strokeWidth={width}
                    strokeDasharray={dash}
                    style={{ pointerEvents: live ? "visiblePainted" : "none", cursor: "move" }}
                    onPointerDown={press(item, undefined)}
                  />
                ))
              )}
              {shape.pending && <PendingMark at={item.view.rings.flat().map(toCanvas)} />}
              {selected &&
                shape.editable &&
                item.view.geometry !== "Point" &&
                item.view.handles.map((handle, i) => {
                  const [x, y] = toCanvas(handle);
                  return (
                    <rect
                      key={i}
                      x={x - 4}
                      y={y - 4}
                      width={8}
                      height={8}
                      fill="white"
                      stroke={shape.color}
                      strokeWidth={1.5}
                      data-guide="shape-handle"
                      style={{ pointerEvents: "visiblePainted", cursor: "crosshair" }}
                      onPointerDown={press(item, i)}
                    />
                  );
                })}
            </g>
          );
        })}
        {preview}
      </svg>
      {drawing && !drawing.ok && (
        <p
          role="status"
          className="pointer-events-none absolute inset-x-0 top-8 px-3 text-center text-xs text-white/85 [text-shadow:0_0_2px_black]"
          data-guide="shape-cannot-draw"
        >
          {intl.formatMessage(messages[drawing.reason])}
        </p>
      )}
    </>
  );
}

/**
 * The mark of a shape still missing required region-level answers: a small warning dot above its
 * topmost point (the task panel's shape list says the same in words).
 */
function PendingMark({ at }: { at: readonly [number, number][] }) {
  const top = at.reduce<[number, number] | undefined>(
    (best, point) => (!best || point[1] < best[1] ? point : best),
    undefined,
  );
  if (!top) return null;
  return (
    <circle
      cx={top[0]}
      cy={top[1] - 10}
      r={4}
      fill="var(--color-warn, #ffb224)"
      stroke="black"
      strokeWidth={1}
      data-guide="shape-pending"
      style={{ pointerEvents: "none" }}
    />
  );
}

/** The selector a drag in progress would save. */
function dragged(drag: Drag): Selector | undefined {
  if (!drag.moved) return undefined;
  return drag.handle === undefined
    ? drag.view.translate(drag.from, drag.to)
    : drag.view.moveHandle(drag.handle, drag.to);
}

/** The corners of the screen-aligned rectangle from `a` to `b` on a plane. */
function boxCorners(a: Vec3, b: Vec3, plane: ViewPlane): Vec3[] {
  const d = sub(b, a);
  const along = (axis: Vec3) => scaled(axis, d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2]);
  return [a, add(a, along(plane.right)), b, add(a, along(plane.up))];
}

/**
 * The drawing keys of one viewer, while it is the open series' viewer and holds the keys: Enter
 * closes a polygon, Escape cancels, puts the tool down or deselects, Delete removes the selected
 * shape and Backspace removes a polygon's last vertex (or the selected shape).
 */
export function ShapeKeys({
  seriesId,
  drafts,
  enabled,
}: {
  seriesId: string;
  drafts: Drafts;
  enabled: boolean;
}) {
  const intl = useIntl();
  const layer = useShapeLayer();
  const on = enabled && layer !== null && layer.series === seriesId;
  const group = intl.formatMessage(messages.group);
  const removeSelected = () => {
    const selected = layer?.shapes.find(({ key }) => key === layer.selected);
    if (selected?.editable) layer?.remove(selected.key);
  };
  const shortcut = (id: string, keys: string, label: string, run: () => void) =>
    on ? { id: `shapes.${id}`, keys, label, group, run } : null;
  useShortcut(
    shortcut("finish", "enter", intl.formatMessage(messages.finish), () =>
      drafts.active()?.finish(),
    ),
  );
  useShortcut(
    shortcut("cancel", "escape", intl.formatMessage(messages.cancel), () => {
      const active = drafts.active();
      if (active) active.cancel();
      else if (layer?.tool) layer.disarm();
      else layer?.select(null);
    }),
  );
  useShortcut(shortcut("delete", "delete", intl.formatMessage(messages.delete), removeSelected));
  useShortcut(
    shortcut("back", "backspace", intl.formatMessage(messages.back), () => {
      const active = drafts.active();
      if (active) active.back();
      else removeSelected();
    }),
  );
  return null;
}
