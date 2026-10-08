/**
 * Labelmaps over one volume view (spec §6, §12): the workspace's masks drawn on a canvas over the
 * viewport, and the brush; and 2D masks over the image of a stack view, painted the same way. Each
 * canvas pixel shows the voxel of the mask's canonical geometry (`specs/geometry/volume-v1.md`)
 * or the image pixel it falls in, so what is drawn is exactly what is stored. With a segmentation
 * tool armed, the primary button paints a disc of the tool's diameter (millimetres; pixels on an
 * image without a pixel spacing) in the view's plane: the label, the label where the image's value lies in a range (threshold),
 * or background (eraser). The workspace keeps the masks, saves and undoes each stroke.
 *
 * Our own layer rather than Cornerstone's segmentation tools: those keep their own labelmap
 * volumes, colour tables and a global undo history, while the mask here must be the host's buffer
 * on our geometry, which it serializes, and every stroke an entry of the workspace's undo stack.
 */
import { Enums, type Types } from "@cornerstonejs/core";
import {
  type Labelmap,
  LabelmapEdit,
  type LabelmapLayer,
  type SegmentationTool,
  type ShownLabelmap,
  useLabelmapLayer,
} from "@yggdrasil/viewer-shell";
import { type RefObject, useEffect, useRef } from "react";
import { add, dot, indexToWorld, norm, scaled, sub, type Vec3, worldToIndex } from "./geometry.ts";
import type { ShapeView, ViewImage } from "./ShapeOverlay.tsx";
import { exposeLabelmapCanvas } from "./testHooks.ts";

/** Others' masks (review, proposals) are drawn this much less opaque than the reader's own. */
const OTHERS = 0.8;

/** The image value at a world position (LPS mm), for the threshold brush. */
export type Sampler = (world: Vec3) => number | undefined;

const vec = (p: Types.Point3 | readonly number[]): Vec3 => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];

/** `#RRGGBB` as a little-endian RGBA word of `ImageData`. */
function rgba(color: string, alpha: number): number {
  const value = Number.parseInt(color.slice(1, 7), 16);
  const [r, g, b] = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  return ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** The alpha (0–255) a mask's fill is drawn with at the layer's opacity. */
export function maskAlpha(opacity: number, own: boolean): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 0));
  return Math.round(255 * clamped * (own ? 1 : OTHERS));
}

/** A mask as one view draws it: where a world position falls in its voxels. */
export interface DrawnMask {
  readonly labelmap: Labelmap;
  readonly segments: ShownLabelmap["segments"];
  readonly own: boolean;
  /** The continuous voxel index `[i, j, k]` of a world position; must be affine. */
  readonly toIndex: (world: Vec3) => Vec3;
}

/**
 * The fill of a `w`×`h` canvas showing `masks`, as little-endian RGBA words: each pixel shows the
 * voxel its centre falls in (`at(x, y)` is the world position of canvas point `[x, y]`), so what
 * is drawn is exactly what is stored.
 */
export function maskPixels(
  w: number,
  h: number,
  at: (x: number, y: number) => Vec3,
  masks: readonly DrawnMask[],
  opacity: number,
): Uint32Array {
  const pixels = new Uint32Array(w * h);
  const [w00, w10, w01] = [at(0.5, 0.5), at(1.5, 0.5), at(0.5, 1.5)];
  for (const { labelmap, segments, own, toIndex } of masks) {
    const { geometry, voxels } = labelmap;
    const [I, J, K] = geometry.dimensions;
    const alpha = maskAlpha(opacity, own);
    if (alpha === 0) continue;
    const colors = new Map<number, number>();
    for (const { value, color } of segments) colors.set(value, rgba(color, alpha));
    const unknown = rgba("#9a9a9a", alpha);
    const i0 = toIndex(w00);
    const dx = sub(toIndex(w10), i0);
    const dy = sub(toIndex(w01), i0);
    for (let y = 0; y < h; y++) {
      let fi = i0[0] + y * dy[0];
      let fj = i0[1] + y * dy[1];
      let fk = i0[2] + y * dy[2];
      for (let x = 0; x < w; x++, fi += dx[0], fj += dx[1], fk += dx[2]) {
        const i = Math.round(fi);
        const j = Math.round(fj);
        const k = Math.round(fk);
        if (i < 0 || j < 0 || k < 0 || i >= I || j >= J || k >= K) continue;
        const value = voxels[i + I * (j + J * k)] ?? 0;
        if (value !== 0) pixels[x + w * y] = colors.get(value) ?? unknown;
      }
    }
  }
  return pixels;
}

/** Draws `masks` on `canvas` as the view shows its plane or image now. */
function render(
  canvas: HTMLCanvasElement,
  view: ShapeView,
  masks: readonly DrawnMask[],
  opacity: number,
) {
  const element = view.viewport.element;
  const [w, h] = [element.clientWidth, element.clientHeight];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const context = canvas.getContext("2d");
  if (!context || w === 0 || h === 0) return;
  context.clearRect(0, 0, w, h);
  if (masks.length === 0) return;
  const image = context.createImageData(w, h);
  new Uint32Array(image.data.buffer).set(
    maskPixels(w, h, (x, y) => vec(view.viewport.canvasToWorld([x, y])), masks, opacity),
  );
  context.putImageData(image, 0, 0);
}

/** The volume masks of a volume view: voxels of their canonical geometry. */
function volumeMasks(shown: readonly ShownLabelmap[]): DrawnMask[] {
  return shown.flatMap(({ labelmap, segments, own, assetId }) =>
    labelmap && assetId === undefined
      ? [
          {
            labelmap,
            segments,
            own,
            toIndex: (world: Vec3) => worldToIndex(labelmap.geometry, world),
          },
        ]
      : [],
  );
}

/**
 * The 2D masks of the image a stack view shows: those on its asset and frame whose pixel grid is
 * the image's (`volume-v1.md` §6, 2D targets), voxel `[x, y, 0]` at pixel `[x, y]`.
 */
export function imageMasks(shown: readonly ShownLabelmap[], image: ViewImage | null): DrawnMask[] {
  if (!image) return [];
  return shown.flatMap(({ labelmap, segments, own, assetId, frame = 0 }) => {
    if (!labelmap || assetId !== image.assetId || frame !== image.frame) return [];
    const [I, J, K] = labelmap.geometry.dimensions;
    if (image.size && (image.size[0] !== I || image.size[1] !== J || K !== 1)) return [];
    const toIndex = (world: Vec3): Vec3 => {
      const [x, y] = image.pixels.fromWorld(world);
      return [x, y, 0];
    };
    return [{ labelmap, segments, own, toIndex }];
  });
}

/**
 * Keeps `canvas` drawn with what `masks()` returns: again (once per frame at most) when the camera,
 * the image, the element's size or the masks' voxels change.
 */
function useMaskCanvas(
  canvas: RefObject<HTMLCanvasElement | null>,
  view: ShapeView,
  shown: readonly ShownLabelmap[],
  masks: () => readonly DrawnMask[],
  opacity: number,
) {
  const element = view.viewport.element;
  const current = useRef({ masks, opacity, shown });
  current.current = { masks, opacity, shown };
  const frame = useRef(0);
  const schedule = useRef(() => {});
  schedule.current = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (canvas.current)
        render(canvas.current, view, current.current.masks(), current.current.opacity);
    });
  };
  useEffect(() => {
    const redraw = () => schedule.current();
    element.addEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    const resize = new ResizeObserver(redraw);
    resize.observe(element);
    return () => {
      element.removeEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
      resize.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [element]);
  // A different set of masks, of their colours or of the opacity draws again and follows their
  // changes.
  const signature = shown
    .map(
      (item) =>
        `${item.labelmap?.id ?? 0}:${item.assetId ?? ""}:${item.own}:${item.segments.map((s) => s.color).join()}`,
    )
    .join("|");
  useEffect(() => {
    schedule.current();
    const leave = current.current.shown.map((item) =>
      item.labelmap?.subscribe(() => schedule.current()),
    );
    return () => {
      for (const unsubscribe of leave) unsubscribe?.();
    };
  }, [signature, opacity]);
}

/** A stroke's tool and mask, and how it paints them in one view. */
interface Brush {
  readonly tool: SegmentationTool;
  readonly target: ShownLabelmap & { readonly labelmap: Labelmap };
  readonly layer: LabelmapLayer;
  /** Paints one disc of the tool centred on world position `centre`. */
  readonly dab: (edit: LabelmapEdit, centre: Vec3) => void;
  /** A stroke starts on `labelmap`. */
  readonly begin?: (labelmap: Labelmap) => void;
}

/** The view's plane axes (unit, world) and world units (millimetres) per CSS pixel. */
function axesOf(view: ShapeView) {
  const origin = vec(view.viewport.canvasToWorld([0, 0]));
  const right = sub(vec(view.viewport.canvasToWorld([1, 0])), origin);
  const down = sub(vec(view.viewport.canvasToWorld([0, 1])), origin);
  const mm = norm(down) || 1;
  return { u: scaled(right, 1 / (norm(right) || 1)), v: scaled(down, 1 / mm), mm };
}

/**
 * The brush over one view: with a tool armed (`brush()` is not null) the primary button paints
 * strokes, which go to the layer once finished, and the cursor circle shows the brush's diameter.
 * It takes the primary button before Cornerstone's tools see it; the other buttons and the wheel
 * stay theirs, so the reader can pan, zoom and scroll while painting.
 */
function useBrush(
  view: ShapeView,
  brush: () => Brush | null,
  cursor: RefObject<SVGCircleElement | null>,
) {
  const element = view.viewport.element;
  const current = useRef(brush);
  current.current = brush;
  useEffect(() => {
    let stroke: { edit: LabelmapEdit; last: Vec3; key: string; brush: Brush } | null = null;
    const canvasPoint = (event: PointerEvent): [number, number] => {
      const box = element.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };
    const worldAt = (event: PointerEvent) => vec(view.viewport.canvasToWorld(canvasPoint(event)));
    const showCursor = (event: PointerEvent | null) => {
      const circle = cursor.current;
      if (!circle) return;
      const now = current.current();
      if (!now || !event) {
        circle.setAttribute("visibility", "hidden");
        return;
      }
      const [x, y] = canvasPoint(event);
      circle.setAttribute("cx", String(x));
      circle.setAttribute("cy", String(y));
      circle.setAttribute("r", String(now.tool.size / 2 / axesOf(view).mm));
      circle.setAttribute("stroke", now.tool.mode === "eraser" ? "#ffffff" : now.tool.color);
      circle.setAttribute("stroke-dasharray", now.tool.mode === "eraser" ? "4 3" : "none");
      circle.setAttribute("visibility", "visible");
    };
    /** Paints from `from` to `to`: discs at most a quarter diameter apart. */
    const segment = (brush: Brush, edit: LabelmapEdit, from: Vec3, to: Vec3) => {
      const length = norm(sub(to, from));
      const count = Math.max(1, Math.ceil(length / Math.max(brush.tool.size / 4, 0.1)));
      for (let s = 1; s <= count; s++) brush.dab(edit, add(from, scaled(sub(to, from), s / count)));
    };

    const down = (event: PointerEvent) => {
      const now = current.current();
      if (event.button !== 0 || !now) return;
      event.preventDefault();
      event.stopPropagation();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      element.setPointerCapture?.(event.pointerId);
      const { labelmap } = now.target;
      now.begin?.(labelmap);
      const edit = new LabelmapEdit(labelmap);
      const world = worldAt(event);
      now.dab(edit, world);
      labelmap.changed();
      stroke = { edit, last: world, key: now.target.key, brush: now };
    };
    const move = (event: PointerEvent) => {
      showCursor(event);
      if (!stroke) return;
      const world = worldAt(event);
      segment(stroke.brush, stroke.edit, stroke.last, world);
      stroke.last = world;
      stroke.edit.labelmap.changed();
    };
    // A cancelled pointer (a touch taken over by the browser, a pen leaving) ends the stroke too:
    // what it painted is kept, marked unsaved and undoable. Its `button` is -1.
    const up = (event: PointerEvent) => {
      if (!stroke || (event.type === "pointerup" && event.button !== 0)) return;
      event.stopPropagation();
      const { edit, key, brush } = stroke;
      stroke = null;
      const diff = edit.finish();
      if (diff) brush.layer.stroke(key, diff);
    };
    const leave = () => showCursor(null);
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up, { capture: true });
    element.addEventListener("pointercancel", up, { capture: true });
    element.addEventListener("pointerleave", leave);
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up, { capture: true });
      element.removeEventListener("pointercancel", up, { capture: true });
      element.removeEventListener("pointerleave", leave);
    };
  }, [element, view, cursor]);
}

/** The voxel a mask's value is painted only where, in threshold mode, the image's value lies. */
function inRange(tool: SegmentationTool, found: number | undefined): boolean {
  const { lower = Number.NEGATIVE_INFINITY, upper = Number.POSITIVE_INFINITY } = tool.range;
  return found !== undefined && found >= lower && found <= upper;
}

/** Paints one disc of `tool` centred on `centre` in a volume view's plane. */
function volumeDab(
  view: ShapeView,
  edit: LabelmapEdit,
  centre: Vec3,
  tool: SegmentationTool,
  sample: Sampler | null,
) {
  const { geometry } = edit.labelmap;
  const [I, J, K] = geometry.dimensions;
  const { u, v } = axesOf(view);
  const radius = tool.size / 2;
  const step = Math.min(...geometry.spacing) / 2;
  const n = Math.ceil(radius / step);
  const threshold = tool.mode === "threshold" ? sample : null;
  const value = tool.mode === "eraser" ? 0 : tool.value;
  const seen = new Set<number>();
  for (let a = -n; a <= n; a++) {
    for (let b = -n; b <= n; b++) {
      if ((a * a + b * b) * step * step > radius * radius) continue;
      const point = add(centre, add(scaled(u, a * step), scaled(v, b * step)));
      const [i, j, k] = worldToIndex(geometry, point).map(Math.round) as [number, number, number];
      if (i < 0 || j < 0 || k < 0 || i >= I || j >= J || k >= K) continue;
      const index = i + I * (j + J * k);
      if (seen.has(index)) continue;
      seen.add(index);
      if (threshold && !inRange(tool, threshold(indexToWorld(geometry, [i, j, k])))) continue;
      edit.set(index, value);
    }
  }
}

/** The value of pixel `[column, row]` of the image on screen, for the threshold brush. */
export type PixelSampler = (pixel: readonly [number, number]) => number | undefined;

/**
 * Paints one disc of `tool` centred on world position `centre` on a 2D mask of `image` (its pixel
 * grid, `volume-v1.md` §6): every pixel whose centre lies within the brush's radius, measured in
 * world units (millimetres where the image has a pixel spacing, pixels where it has none), and
 * always the pixel under the centre, so the smallest brush paints one pixel. In threshold mode
 * only pixels whose image value lies in the range.
 */
export function imageDab(
  image: ViewImage,
  edit: LabelmapEdit,
  centre: Vec3,
  tool: SegmentationTool,
  sample: PixelSampler | null,
) {
  const [I, J] = edit.labelmap.geometry.dimensions;
  const { pixels } = image;
  const [cx, cy] = pixels.fromWorld(centre);
  const origin = pixels.toWorld([0, 0]);
  const sx = norm(sub(pixels.toWorld([1, 0]), origin)) || 1;
  const sy = norm(sub(pixels.toWorld([0, 1]), origin)) || 1;
  const radius = tool.size / 2;
  const value = tool.mode === "eraser" ? 0 : tool.value;
  const put = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= I || j >= J) return;
    if (tool.mode === "threshold" && !inRange(tool, sample?.([i, j]))) return;
    edit.set(i + I * j, value);
  };
  for (let j = Math.ceil(cy - radius / sy); j <= Math.floor(cy + radius / sy); j++) {
    for (let i = Math.ceil(cx - radius / sx); i <= Math.floor(cx + radius / sx); i++) {
      if (((i - cx) * sx) ** 2 + ((j - cy) * sy) ** 2 <= radius * radius) put(i, j);
    }
  }
  put(Math.round(cx), Math.round(cy));
}

/**
 * 2D masks over a stack view (asset-level labelmaps), on the image they lie on; with the brush
 * armed on the reader's mask of the image on screen, the primary button paints it.
 */
export function ImageLabelmapOverlay({
  view,
  seriesId,
  sample,
}: {
  view: ShapeView | null;
  seriesId: string;
  sample: PixelSampler | null;
}) {
  const layer = useLabelmapLayer();
  if (!layer || !view) return null;
  return <ImageOverlay layer={layer} view={view} seriesId={seriesId} sample={sample} />;
}

function ImageOverlay({
  layer,
  view,
  seriesId,
  sample,
}: {
  layer: LabelmapLayer;
  view: ShapeView;
  seriesId: string;
  sample: PixelSampler | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<SVGCircleElement>(null);
  const shown = layer.labelmaps.filter(
    (item) => item.seriesId === seriesId && item.assetId !== undefined,
  );
  const current = useRef({ shown, layer, sample });
  current.current = { shown, layer, sample };
  useMaskCanvas(canvas, view, shown, () => imageMasks(shown, view.image()), layer.opacity);
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    exposeLabelmapCanvas(seriesId, view.name, target);
    return () => exposeLabelmapCanvas(seriesId, view.name, null);
  }, [seriesId, view.name]);
  // The brush paints the armed mask only while its image is the one on screen, on its grid.
  const brush = (): Brush | null => {
    const { layer, shown, sample } = current.current;
    const tool = layer.tool;
    const image = view.image();
    if (!tool || !image) return null;
    const target = shown.find((item) => item.key === tool.key && item.editable);
    if (!target?.labelmap || imageMasks([target], image).length === 0) return null;
    return {
      tool,
      target: { ...target, labelmap: target.labelmap },
      layer,
      dab: (edit, centre) => imageDab(image, edit, centre, tool, sample),
    };
  };
  useBrush(view, brush, cursor);
  const armed = layer.tool !== null && shown.some((item) => item.key === layer.tool?.key);
  useEffect(() => {
    if (!armed) cursor.current?.setAttribute("visibility", "hidden");
  }, [armed]);
  return (
    <>
      <canvas
        ref={canvas}
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full [image-rendering:pixelated]"
        data-guide="labelmap-overlay"
        data-view={view.name}
      />
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-hidden">
        <circle
          ref={cursor}
          fill="none"
          strokeWidth={1.5}
          visibility="hidden"
          data-guide="labelmap-brush"
        />
      </svg>
    </>
  );
}

/** The index axis most nearly along the view's normal: the slices a stroke paints across. */
function axisAlong(shown: ShownLabelmap, normal: Vec3): 0 | 1 | 2 {
  const direction = shown.labelmap?.geometry.direction ?? [];
  let best: 0 | 1 | 2 = 2;
  let score = -1;
  for (const axis of [0, 1, 2] as const) {
    const d = direction[axis];
    const along = d ? Math.abs(dot(d as Vec3, normal)) : 0;
    if (along > score) [best, score] = [axis, along];
  }
  return best;
}

export function LabelmapOverlay({
  view,
  seriesId,
  sample,
}: {
  view: ShapeView | null;
  seriesId: string;
  sample: Sampler | null;
}) {
  const layer = useLabelmapLayer();
  if (!layer || !view) return null;
  return <Overlay layer={layer} view={view} seriesId={seriesId} sample={sample} />;
}

function Overlay({
  layer,
  view,
  seriesId,
  sample,
}: {
  layer: LabelmapLayer;
  view: ShapeView;
  seriesId: string;
  sample: Sampler | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<SVGCircleElement>(null);
  const shown = layer.labelmaps.filter(
    (item) => item.seriesId === seriesId && item.assetId === undefined,
  );
  const target = layer.tool
    ? shown.find((item) => item.key === layer.tool?.key && item.editable && item.labelmap)
    : undefined;
  const armed = target && layer.tool ? { tool: layer.tool, target } : null;

  // The latest values for the native listeners below.
  const current = useRef({ shown, armed, layer, sample });
  current.current = { shown, armed, layer, sample };
  useMaskCanvas(canvas, view, shown, () => volumeMasks(shown), layer.opacity);
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    exposeLabelmapCanvas(seriesId, view.name, target);
    return () => exposeLabelmapCanvas(seriesId, view.name, null);
  }, [seriesId, view.name]);

  useBrush(
    view,
    () => {
      const { armed: now, sample: sampler } = current.current;
      const labelmap = now?.target.labelmap;
      if (!now || !labelmap) return null;
      return {
        tool: now.tool,
        target: { ...now.target, labelmap },
        layer: current.current.layer,
        dab: (edit, centre) => volumeDab(view, edit, centre, now.tool, sampler),
        begin: (painted) => {
          const normal = view.viewport.getCamera().viewPlaneNormal;
          if (normal) painted.axis = axisAlong(now.target, vec(normal));
        },
      };
    },
    cursor,
  );

  // The cursor goes when the tool is put down.
  useEffect(() => {
    if (!armed) cursor.current?.setAttribute("visibility", "hidden");
  }, [armed]);

  return (
    <>
      <canvas
        ref={canvas}
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full [image-rendering:pixelated]"
        data-guide="labelmap-overlay"
        data-view={view.name}
      />
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-hidden">
        <circle
          ref={cursor}
          fill="none"
          strokeWidth={1.5}
          visibility="hidden"
          data-guide="labelmap-brush"
        />
      </svg>
    </>
  );
}
