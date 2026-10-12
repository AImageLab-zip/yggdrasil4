/**
 * The slide viewer (spec §5, WP-88): a whole-slide image's pyramid drawn tile by tile on a
 * canvas. Only the tiles on screen are read, by range, through the host's decrypting reader, and
 * decoded in memory (JPEG tiles with `ImageDecoder`, others here), never through a Blob or URL.
 * The level drawn is the coarsest whose pixels are no larger than the screen's; coarser levels'
 * tiles already decoded show underneath while finer ones arrive. Drag to pan, wheel or pinch to
 * zoom, with keys and buttons for both.
 *
 * Shapes are the workspace's, drawn by `ShapeOverlay` as on pictures: this view is a viewport
 * whose world is the slide's level-0 pixels (in millimetres when the scanner recorded a scale), and
 * `slide` selectors are those pixels (`slideLayer` turns them into the overlay's pixel selectors
 * and back). Not Cornerstone: a slide is no one image a GPU texture holds.
 */
import { Enums, type Types } from "@cornerstonejs/core";
import {
  readSlide,
  type Slide,
  type TileIndex,
  tileIndex,
  tileStream,
} from "@yggdrasil/deid/slide";
import type { ViewerProps } from "@yggdrasil/plugin-api";
import type { Selector, SlideAssetStructure, Target } from "@yggdrasil/specs";
import { IconButton } from "@yggdrasil/ui";
import {
  type ShapeLayer,
  ShapeLayerContext,
  ToolbarGroup,
  useShapeLayer,
  useShortcut,
  useViewerCell,
} from "@yggdrasil/viewer-shell";
import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import {
  Drafts,
  ShapeKeys,
  ShapeOverlay,
  type ShapeView,
  useShapeEditing,
} from "./ShapeOverlay.tsx";
import {
  allTiles,
  type CanvasSize,
  canvasToImage,
  fitCamera,
  imageToCanvas,
  levelFor,
  lzwDecode,
  MAX_ZOOM,
  minZoom,
  pan,
  type SlideCamera,
  slideScaleBar,
  type TileRef,
  tileKey,
  toRgba,
  undoPredictor,
  visibleTiles,
  zoomAt,
} from "./slide.ts";

const messages = defineMessages({
  group: { id: "slideViewer.group", defaultMessage: "Slide viewer" },
  tools: { id: "slideViewer.tools", defaultMessage: "Slide tools" },
  zoomIn: { id: "slideViewer.zoomIn", defaultMessage: "Zoom in" },
  zoomOut: { id: "slideViewer.zoomOut", defaultMessage: "Zoom out" },
  fit: { id: "slideViewer.fit", defaultMessage: "Show the whole slide" },
  left: { id: "slideViewer.left", defaultMessage: "Pan left" },
  right: { id: "slideViewer.right", defaultMessage: "Pan right" },
  up: { id: "slideViewer.up", defaultMessage: "Pan up" },
  down: { id: "slideViewer.down", defaultMessage: "Pan down" },
  loading: { id: "slideViewer.loading", defaultMessage: "Decrypting the slide…" },
  failed: { id: "slideViewer.failed", defaultMessage: "The slide could not be shown." },
  someFailed: {
    id: "slideViewer.someFailed",
    defaultMessage: "Some tiles of this slide could not be shown.",
  },
  noDecoder: {
    id: "slideViewer.noDecoder",
    defaultMessage:
      "This browser cannot decode the slide's JPEG tiles (it has no ImageDecoder). Use a recent Chrome, Edge or Firefox.",
  },
  notSlide: {
    id: "slideViewer.notSlide",
    defaultMessage: "This series holds no slide this viewer reads.",
  },
});
const magnificationMessage = defineMessage<{ magnification: number }>({
  id: "slideViewer.magnification",
  defaultMessage: "{magnification}× scan",
});
const zoomMessage = defineMessage<{ zoom: string }>({
  id: "slideViewer.zoom",
  defaultMessage: "Zoom {zoom}",
});
const scaleMessage = defineMessage<{ micrometres: number }>({
  id: "slideViewer.scale",
  defaultMessage: "{micrometres} µm",
});

/** Decoded tiles kept per viewer, in bytes of RGBA. */
const CACHE_BYTES = 256 * 1024 * 1024;
/** Tiles read and decoded at once. */
const PARALLEL = 6;
/** A zoom step of the buttons and keys, and a wheel notch's (deltaY 100). */
const STEP = 1.5;
/** How far an arrow key pans: a fifth of the view. */
const PAN_PART = 0.2;

type Status =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: "failed" | "noDecoder" | "notSlide" };

interface Cached {
  readonly bitmap: ImageBitmap;
  readonly bytes: number;
}

/** What the readouts and test attributes show, updated after each frame. */
interface Readout {
  readonly level: number;
  readonly zoom: number;
  readonly cx: number;
  readonly cy: number;
  readonly drawn: number;
  readonly failed: number;
}

/**
 * The view of one slide: camera, tile reads, decoding, cache and drawing. It is also the
 * viewport the shape overlay maps through (`ViewportLike`).
 */
class SlideView {
  readonly element: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly slide: Slide;
  private readonly structure: SlideAssetStructure;
  private readonly read: (start: number, end: number) => Promise<Uint8Array>;
  /** Millimetres per level-0 pixel, or 1 (world units are pixels) without a scale. */
  readonly mm: number;
  camera: SlideCamera = { cx: 0, cy: 0, zoom: 1 };
  private size: CanvasSize = { width: 1, height: 1 };
  private readonly indexes = new Map<number, Promise<TileIndex>>();
  private readonly cache = new Map<string, Cached>();
  private cached = 0;
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private queue: TileRef[] = [];
  private running = 0;
  private frame = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();
  private readout: Readout = { level: 0, zoom: 1, cx: 0, cy: 0, drawn: 0, failed: 0 };
  private fitted = false;

  constructor(
    element: HTMLDivElement,
    canvas: HTMLCanvasElement,
    slide: Slide,
    structure: SlideAssetStructure,
    read: (start: number, end: number) => Promise<Uint8Array>,
  ) {
    this.element = element;
    this.canvas = canvas;
    this.slide = slide;
    this.structure = structure;
    this.read = read;
    this.mm = structure.mpp ? structure.mpp / 1000 : 1;
  }

  // --- ViewportLike, for the shape overlay ---

  getCamera(): Types.ICamera {
    const { cx, cy, zoom } = this.camera;
    const focal: Types.Point3 = [(cx - 0.5) * this.mm, (cy - 0.5) * this.mm, 0];
    return {
      focalPoint: focal,
      position: [focal[0], focal[1], -1],
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
      parallelProjection: true,
      parallelScale: (this.size.height / 2 / zoom) * this.mm,
    } as Types.ICamera;
  }

  canvasToWorld(point: Types.Point2): Types.Point3 {
    const [u, v] = canvasToImage(this.camera, this.size, [point[0], point[1]]);
    return [(u - 0.5) * this.mm, (v - 0.5) * this.mm, 0];
  }

  worldToCanvas(world: Types.Point3): Types.Point2 {
    const u = world[0] / this.mm + 0.5;
    const v = world[1] / this.mm + 0.5;
    return imageToCanvas(this.camera, this.size, [u, v]);
  }

  // --- State for React ---

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  current = (): Readout => this.readout;

  // --- Camera ---

  bounds() {
    return { min: minZoom(this.structure, this.size), max: MAX_ZOOM };
  }

  resize(): void {
    const box = this.element.getBoundingClientRect();
    const size = { width: Math.max(1, box.width), height: Math.max(1, box.height) };
    if (size.width === this.size.width && size.height === this.size.height) return;
    this.size = size;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(size.width * ratio);
    this.canvas.height = Math.round(size.height * ratio);
    // Fitted once the element has a size (a hidden zone has none yet).
    if (!this.fitted && box.width > 1 && box.height > 1) {
      this.fitted = true;
      this.camera = fitCamera(this.structure, size);
    }
    this.render();
  }

  set(camera: SlideCamera): void {
    this.camera = camera;
    this.render();
  }

  fit(): void {
    this.set(fitCamera(this.structure, this.size));
  }

  zoomBy(factor: number, at?: readonly [number, number]): void {
    const point = at ?? [this.size.width / 2, this.size.height / 2];
    this.set(zoomAt(this.camera, this.size, factor, point, this.bounds()));
  }

  panBy(dx: number, dy: number): void {
    this.set(pan(this.camera, this.structure, dx, dy));
  }

  panPart(x: number, y: number): void {
    this.panBy(-x * this.size.width * PAN_PART, -y * this.size.height * PAN_PART);
  }

  // --- Drawing ---

  render(): void {
    if (this.closed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    const context = this.canvas.getContext("2d");
    if (!context || this.closed) return;
    const ratio = this.canvas.width / this.size.width;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = "#000";
    context.fillRect(0, 0, this.canvas.width, this.canvas.height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const levels = this.structure.levels.length;
    const level = levelFor(this.structure, this.camera.zoom, ratio);
    // Smooth when shrinking; past one screen pixel per image pixel, show the pixels.
    context.imageSmoothingEnabled = this.camera.zoom * ratio < 2;
    context.imageSmoothingQuality = "high";
    let drawn = 0;
    // Coarser levels first, so finer tiles cover them as they arrive.
    for (let at = levels - 1; at >= level; at--) {
      for (const tile of visibleTiles(this.structure, at, this.camera, this.size)) {
        const cached = this.cache.get(tileKey(tile));
        if (!cached) continue;
        // Least recently used last: touch it.
        this.cache.delete(tileKey(tile));
        this.cache.set(tileKey(tile), cached);
        const [x, y] = imageToCanvas(this.camera, this.size, [tile.x, tile.y]);
        const width = tile.width * this.camera.zoom;
        const height = tile.height * this.camera.zoom;
        context.drawImage(cached.bitmap, 0, 0, tile.columns, tile.rows, x, y, width, height);
        if (at === level) drawn++;
      }
    }
    // The coarsest level is the backdrop: all of it, first; then what the view needs.
    const wanted = [
      ...allTiles(this.structure, levels - 1),
      ...(level < levels - 1 ? visibleTiles(this.structure, level, this.camera, this.size) : []),
    ].filter((tile) => {
      const key = tileKey(tile);
      return !this.cache.has(key) && !this.pending.has(key) && !this.failed.has(key);
    });
    this.queue = wanted;
    this.pump();
    this.readout = {
      level,
      zoom: this.camera.zoom,
      cx: this.camera.cx,
      cy: this.camera.cy,
      drawn,
      failed: this.failed.size,
    };
    this.element.dispatchEvent(new CustomEvent(Enums.Events.IMAGE_RENDERED));
    for (const listener of this.listeners) listener();
  }

  // --- Tiles ---

  private pump(): void {
    while (this.running < PARALLEL && this.queue.length > 0) {
      const tile = this.queue.shift() as TileRef;
      const key = tileKey(tile);
      if (this.cache.has(key) || this.pending.has(key)) continue;
      this.pending.add(key);
      this.running++;
      this.load(tile)
        .then((bitmap) => {
          if (this.closed) {
            bitmap.close();
            return;
          }
          this.store(key, bitmap);
        })
        .catch((error: unknown) => {
          if (this.closed) return;
          console.error(error);
          this.failed.add(key);
        })
        .finally(() => {
          this.pending.delete(key);
          this.running--;
          if (this.closed) return;
          this.render();
        });
    }
  }

  private index(level: number): Promise<TileIndex> {
    let index = this.indexes.get(level);
    if (!index) {
      const image = this.slide.levels[level];
      if (!image) return Promise.reject(new Error(`no level ${level}`));
      index = tileIndex(this.slide.tiff, image);
      this.indexes.set(level, index);
    }
    return index;
  }

  private async load(tile: TileRef): Promise<ImageBitmap> {
    const image = this.slide.levels[tile.level];
    if (!image) throw new Error(`no level ${tile.level}`);
    const index = await this.index(tile.level);
    const at = tile.row * index.columns + tile.column;
    const offset = index.offsets[at] ?? 0;
    const count = index.counts[at] ?? 0;
    const data = await this.read(offset, offset + count);
    const columns = image.tileWidth;
    // Strips and edge tiles: the rows the data holds.
    const rows = image.tiled ? image.tileHeight : tile.rows;
    if (image.codec === "jpeg") return decodeJpeg(tileStream(image, index, data));
    let raw: Uint8Array;
    const expected = columns * rows * image.samples;
    if (image.codec === "raw") raw = data;
    else if (image.codec === "lzw") raw = lzwDecode(data, expected);
    else raw = await inflate(data, expected);
    if (raw.length < expected) throw new Error("a short tile");
    if (image.predictor) undoPredictor(raw, columns, rows, image.samples);
    const rgba = toRgba(raw, columns * rows, image.samples);
    return createImageBitmap(new ImageData(rgba, columns, rows));
  }

  private store(key: string, bitmap: ImageBitmap): void {
    const bytes = bitmap.width * bitmap.height * 4;
    this.cache.set(key, { bitmap, bytes });
    this.cached += bytes;
    for (const [old, entry] of this.cache) {
      if (this.cached <= CACHE_BYTES) break;
      // The coarsest level stays: it is the backdrop of every view.
      if (old.startsWith(`${this.structure.levels.length - 1}/`)) continue;
      entry.bitmap.close();
      this.cache.delete(old);
      this.cached -= entry.bytes;
    }
  }

  close(): void {
    this.closed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    for (const { bitmap } of this.cache.values()) bitmap.close();
    this.cache.clear();
    this.queue = [];
    this.listeners.clear();
  }
}

/** A JPEG tile decoded in memory (WebCodecs `ImageDecoder`), as a bitmap. */
async function decodeJpeg(bytes: Uint8Array): Promise<ImageBitmap> {
  if (typeof ImageDecoder === "undefined") throw new NoDecoder();
  const decoder = new ImageDecoder({ data: bytes, type: "image/jpeg" });
  try {
    const { image } = await decoder.decode();
    try {
      return await createImageBitmap(image);
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}

class NoDecoder extends Error {}

/** Inflates a zlib (TIFF Deflate) stream, stopping a little past the bytes a tile holds. */
async function inflate(data: Uint8Array, expected: number): Promise<Uint8Array> {
  // A stream of the bytes themselves: plaintext never becomes a Blob (§4.7).
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data.slice());
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const room = Math.min(value.length, expected - length);
    out.set(value.subarray(0, room), length);
    length += room;
    if (length >= expected) {
      await reader.cancel();
      break;
    }
  }
  return out.subarray(0, length);
}

/** `slide` selectors of this slide as the overlay's pixel selectors (frame 0), and back. */
export function slideLayer(outer: ShapeLayer, seriesId: string, assetId: string): ShapeLayer {
  const ours = (target: Target) =>
    target.kind === "series" ? target.id === seriesId : target.id === assetId;
  const toPixel = (selector: Selector): Selector =>
    selector.space === "slide"
      ? { space: "pixel", frame: 0, ...(selector.geometry && { geometry: selector.geometry }) }
      : selector;
  const toSlide = (selector: Selector): Selector =>
    selector.space === "pixel"
      ? { space: "slide", ...(selector.geometry && { geometry: selector.geometry }) }
      : selector;
  const targetOf = (key: string) => outer.shapes.find((shape) => shape.key === key)?.target;
  const back = (key: string, selector: Selector) => {
    const target = targetOf(key);
    return target && ours(target) ? toSlide(selector) : selector;
  };
  return {
    ...outer,
    shapes: outer.shapes.map((shape) =>
      ours(shape.target) ? { ...shape, selector: toPixel(shape.selector) } : shape,
    ),
    add: (target, selector, measurements) =>
      outer.add(target, ours(target) ? toSlide(selector) : selector, measurements),
    change: (key, selector, measurements) => outer.change(key, back(key, selector), measurements),
    cut: (key, selector) => outer.cut(key, back(key, selector)),
  };
}

export default function SlideViewer({ target, assets, read }: ViewerProps) {
  const intl = useIntl();
  const { active } = useViewerCell();
  const element = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [view, setView] = useState<SlideView | null>(null);
  const [shapeView, setShapeView] = useState<ShapeView | null>(null);
  const drafts = useMemo(() => new Drafts(), []);
  const editingShape = useShapeEditing(drafts);
  const outer = useShapeLayer();
  const asset = assets.length === 1 ? assets[0] : undefined;
  const structure = asset?.meta.slide;

  useEffect(() => {
    const host = element.current;
    const surface = canvas.current;
    if (!host || !surface) return;
    if (!asset || !structure || asset.size === undefined) {
      setStatus({ kind: "error", message: "notSlide" });
      return;
    }
    let closed = false;
    let current: SlideView | null = null;
    const ranged = (start: number, end: number) => read(asset.id, start, end);
    const cleanups: (() => void)[] = [];
    (async () => {
      const slide = await readSlide({ size: asset.size ?? 0, read: ranged });
      if (closed) return;
      if (typeof ImageDecoder === "undefined" && slide.levels.some((l) => l.codec === "jpeg")) {
        setStatus({ kind: "error", message: "noDecoder" });
        return;
      }
      const slideView = new SlideView(host, surface, slide, structure, ranged);
      current = slideView;
      slideView.resize();
      const observer = new ResizeObserver(() => slideView.resize());
      observer.observe(host);
      cleanups.push(() => observer.disconnect());

      // Pan with a drag of the primary (or middle) button; the shape tools take the primary
      // button first when armed (their capture listener cancels the press).
      const pointers = new Map<number, [number, number]>();
      let pinch: { distance: number } | null = null;
      const local = (event: PointerEvent): [number, number] => {
        const box = host.getBoundingClientRect();
        return [event.clientX - box.left, event.clientY - box.top];
      };
      const down = (event: PointerEvent) => {
        if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        pointers.set(event.pointerId, local(event));
        host.setPointerCapture?.(event.pointerId);
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()] as [[number, number], [number, number]];
          pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]) };
        }
      };
      const move = (event: PointerEvent) => {
        const last = pointers.get(event.pointerId);
        if (!last) return;
        const now = local(event);
        if (pointers.size === 2 && pinch) {
          const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
          if (!other) return;
          const distance = Math.hypot(now[0] - other[0], now[1] - other[1]);
          const middle: [number, number] = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
          if (pinch.distance > 0) slideView.zoomBy(distance / pinch.distance, middle);
          slideView.panBy((now[0] - last[0]) / 2, (now[1] - last[1]) / 2);
          pinch = { distance };
        } else if (pointers.size === 1) {
          slideView.panBy(now[0] - last[0], now[1] - last[1]);
        }
        pointers.set(event.pointerId, now);
      };
      const up = (event: PointerEvent) => {
        pointers.delete(event.pointerId);
        if (pointers.size < 2) pinch = null;
      };
      const wheel = (event: WheelEvent) => {
        event.preventDefault();
        const notches = event.deltaMode === 0 ? event.deltaY / 100 : event.deltaY / 3;
        slideView.zoomBy(STEP ** -notches, local(event as unknown as PointerEvent));
      };
      const listen = <K extends keyof HTMLElementEventMap>(
        type: K,
        listener: (event: HTMLElementEventMap[K]) => void,
        options?: AddEventListenerOptions,
      ) => {
        host.addEventListener(type, listener, options);
        cleanups.push(() => host.removeEventListener(type, listener, options));
      };
      listen("pointerdown", down);
      listen("pointermove", move);
      listen("pointerup", up);
      listen("pointercancel", up);
      listen("wheel", wheel, { passive: false });
      listen("contextmenu", (event) => event.preventDefault());

      setView(slideView);
      const mm = slideView.mm;
      setShapeView({
        name: "slide",
        viewport: slideView,
        half: () => Number.POSITIVE_INFINITY,
        patient: false,
        image: () => ({
          assetId: asset.id,
          frame: 0,
          pixels: {
            toWorld: ([x, y]) => [x * mm, y * mm, 0],
            fromWorld: ([x, y]) => [x / mm, y / mm],
          },
          size: [structure.width, structure.height],
        }),
        millimetres: () => structure.mpp !== undefined,
      });
      setStatus({ kind: "ready" });
    })().catch((error: unknown) => {
      if (closed) return;
      console.error(error);
      setStatus({ kind: "error", message: "failed" });
    });
    return () => {
      closed = true;
      for (const cleanup of cleanups) cleanup();
      current?.close();
      setView(null);
      setShapeView(null);
    };
  }, [asset, structure, read]);

  const readout = useSyncExternalStore(view?.subscribe ?? noSubscribe, view?.current ?? noReadout);
  const layer = useMemo(
    () => (outer && asset ? slideLayer(outer, target.id, asset.id) : outer),
    [outer, target.id, asset],
  );

  const ready = status.kind === "ready";
  const controls = ready && active;
  const group = intl.formatMessage(messages.group);
  const shortcut = (id: string, keys: string, label: keyof typeof messages, run: () => void) =>
    controls
      ? { id: `slide.${id}`, keys, label: intl.formatMessage(messages[label]), group, run }
      : null;
  useShortcut(shortcut("zoom-in", "=", "zoomIn", () => view?.zoomBy(STEP)));
  useShortcut(shortcut("zoom-out", "-", "zoomOut", () => view?.zoomBy(1 / STEP)));
  useShortcut(shortcut("fit", "r", "fit", () => view?.fit()));
  // While the selected shape is on screen with no tool armed, the arrow keys move it (WP-59).
  const panning = controls && !editingShape;
  useShortcut(panning ? shortcut("left", "arrowleft", "left", () => view?.panPart(-1, 0)) : null);
  useShortcut(panning ? shortcut("right", "arrowright", "right", () => view?.panPart(1, 0)) : null);
  useShortcut(panning ? shortcut("up", "arrowup", "up", () => view?.panPart(0, -1)) : null);
  useShortcut(panning ? shortcut("down", "arrowdown", "down", () => view?.panPart(0, 1)) : null);

  const bar = structure?.mpp && ready ? slideScaleBar(structure.mpp, readout.zoom, 120) : undefined;
  const text =
    "pointer-events-none absolute font-mono text-xs text-white/85 [text-shadow:0_0_2px_black]";
  return (
    <div className="absolute inset-0" data-guide="slide-viewer" data-state={status.kind}>
      {controls && (
        <ToolbarGroup label={intl.formatMessage(messages.tools)} data-guide="slide-tools">
          <IconButton
            icon={ZoomIn}
            label={intl.formatMessage(messages.zoomIn)}
            onPress={() => view?.zoomBy(STEP)}
            data-guide="slide-zoom-in"
          />
          <IconButton
            icon={ZoomOut}
            label={intl.formatMessage(messages.zoomOut)}
            onPress={() => view?.zoomBy(1 / STEP)}
            data-guide="slide-zoom-out"
          />
          <IconButton
            icon={Maximize}
            label={intl.formatMessage(messages.fit)}
            onPress={() => view?.fit()}
            data-guide="slide-fit"
          />
        </ToolbarGroup>
      )}
      <div
        ref={element}
        className="absolute inset-0 cursor-crosshair touch-none"
        data-guide="slide-canvas"
        data-level={readout.level}
        data-zoom={readout.zoom}
        data-cx={readout.cx}
        data-cy={readout.cy}
        data-drawn={readout.drawn}
      >
        <canvas ref={canvas} className="absolute inset-0 size-full" />
      </div>
      <ShapeLayerContext.Provider value={layer}>
        <ShapeOverlay view={shapeView} seriesId={target.id} assets={assets} drafts={drafts} />
        <ShapeKeys seriesId={target.id} drafts={drafts} enabled={controls} />
      </ShapeLayerContext.Provider>
      {ready && (
        <>
          <p className={`${text} start-2 bottom-2`} data-guide="slide-zoom">
            {intl.formatMessage(zoomMessage, {
              zoom: intl.formatNumber(readout.zoom, { style: "percent", maximumFractionDigits: 1 }),
            })}
            {structure?.magnification
              ? ` · ${intl.formatMessage(magnificationMessage, {
                  magnification: structure.magnification,
                })}`
              : ""}
          </p>
          {bar && (
            <div
              className={`${text} bottom-2 end-2 flex flex-col items-end gap-0.5`}
              data-guide="slide-scale"
            >
              <span>{intl.formatMessage(scaleMessage, { micrometres: bar.micrometres })}</span>
              <span
                className="block h-1.5 border-x border-b border-white/85"
                style={{ width: `${bar.pixels}px` }}
              />
            </div>
          )}
          {readout.failed > 0 && (
            <p
              role="alert"
              className="absolute inset-x-0 top-0 bg-surface px-3 py-1 text-sm text-warn-fg"
              data-guide="slide-load-failed"
            >
              {intl.formatMessage(messages.someFailed)}
            </p>
          )}
        </>
      )}
      {status.kind === "loading" && <Note>{intl.formatMessage(messages.loading)}</Note>}
      {status.kind === "error" && <Note alert>{intl.formatMessage(messages[status.message])}</Note>}
    </div>
  );
}

const noSubscribe = () => () => {};
const NO_READOUT: Readout = { level: 0, zoom: 1, cx: 0, cy: 0, drawn: 0, failed: 0 };
const noReadout = () => NO_READOUT;

function Note({ children, alert = false }: { children: string; alert?: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center">
      <p role={alert ? "alert" : "status"} className="max-w-sm text-sm text-fg-muted">
        {children}
      </p>
    </div>
  );
}
