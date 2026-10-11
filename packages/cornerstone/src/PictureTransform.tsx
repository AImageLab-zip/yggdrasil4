/**
 * Picture editing (WP-85, Yggdrasil 3 parity P7): the stack viewer's tools to crop, mirror and
 * rotate a picture, kept as a display transform in the series' metadata through the workspace
 * (`ShapeLayer.setTransform`), and the mask that hides what a crop leaves out. The stored image
 * never changes; the viewer turns its camera (`transform.ts`), so shapes and masks follow.
 *
 * Every change is stored when it is made (no Save step). The tools show only where the workspace
 * lets the reader change the transform (members who may upload: it changes every reader's view).
 */
import { Enums } from "@cornerstonejs/core";
import { Button, IconButton, NumberField, ToggleButton } from "@yggdrasil/ui";
import { type PictureTransform, ToolbarGroup, useShapeLayer } from "@yggdrasil/viewer-shell";
import {
  Crop,
  FlipHorizontal2,
  FlipVertical2,
  ImageUpscale,
  RotateCcwSquare,
  RotateCwSquare,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { defineMessages, useIntl } from "react-intl";
import type { Vec3 } from "./geometry.ts";
import type { ShapeView, ViewImage } from "./ShapeOverlay.tsx";
import type { Vec2 } from "./shapes.ts";
import {
  cropped,
  type DisplayMap,
  displayMap,
  isIdentity,
  mirrored,
  shownCorners,
  turned,
  uncropped,
  withRotation,
} from "./transform.ts";

const messages = defineMessages({
  group: { id: "pictureEdit.group", defaultMessage: "Picture" },
  edit: { id: "pictureEdit.edit", defaultMessage: "Crop, mirror and rotate the picture" },
  hint: {
    id: "pictureEdit.hint",
    defaultMessage:
      "Changes apply to every reader's view and are stored at once. The stored image is unchanged; shapes keep their place on it.",
  },
  rotateLeft: { id: "pictureEdit.rotateLeft", defaultMessage: "Rotate 90° left" },
  rotateRight: { id: "pictureEdit.rotateRight", defaultMessage: "Rotate 90° right" },
  mirrorHorizontal: { id: "pictureEdit.mirrorHorizontal", defaultMessage: "Mirror left to right" },
  mirrorVertical: { id: "pictureEdit.mirrorVertical", defaultMessage: "Mirror top to bottom" },
  angle: { id: "pictureEdit.angle", defaultMessage: "Rotation" },
  crop: { id: "pictureEdit.crop", defaultMessage: "Crop" },
  cropHint: {
    id: "pictureEdit.cropHint",
    defaultMessage: "Drag a rectangle over the part of the picture to keep.",
  },
  uncrop: { id: "pictureEdit.uncrop", defaultMessage: "Remove the crop" },
  reset: { id: "pictureEdit.reset", defaultMessage: "Show the original picture" },
  close: { id: "pictureEdit.close", defaultMessage: "Close" },
  failed: {
    id: "pictureEdit.failed",
    defaultMessage: "The change could not be stored. Try again.",
  },
});

/** A drag shorter than this (CSS pixels) is a click, not a crop. */
const DRAG_PX = 3;

/** The transform shown on the image on screen and its map, if the image is a picture. */
function currentMap(
  image: ViewImage | null,
  transform: PictureTransform | undefined,
  orientation: number,
): DisplayMap | null {
  if (!image?.size) return null;
  return displayMap(transform, image.size, orientation);
}

/** Canvas point (CSS pixels) of a stored image's pixel position. */
function screenOf(view: ShapeView, image: ViewImage, pixel: Vec2): [number, number] {
  const world = image.pixels.toWorld(pixel);
  const [x = 0, y = 0] = view.viewport.worldToCanvas([...world] as [number, number, number]);
  return [x, y];
}

/** Redraws on every render of the viewport (camera moves, new images). */
function useRedraw(view: ShapeView | null) {
  const [, setTick] = useState(0);
  const element = view?.viewport.element;
  useEffect(() => {
    if (!element) return;
    const redraw = () => setTick((tick) => tick + 1);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    return () => element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
  }, [element]);
}

/**
 * Hides what a crop leaves out: the viewport outside the crop's rectangle is black, under the
 * masks and shapes, which still show where they lie.
 */
export function CropMask({
  view,
  transformOf,
  orientation,
}: {
  view: ShapeView | null;
  /** The transform the viewer shows on an image. */
  transformOf: (assetId: string, frame: number) => PictureTransform | undefined;
  orientation: (assetId: string) => number;
}) {
  useRedraw(view);
  const image = view?.image() ?? null;
  const transform = image ? transformOf(image.assetId, image.frame) : undefined;
  if (!view || view.patient || !image || !transform?.crop) return null;
  const map = currentMap(image, transform, orientation(image.assetId));
  if (!map) return null;
  const { clientWidth: w, clientHeight: h } = view.viewport.element;
  const hole = shownCorners(map).map((corner) => screenOf(view, image, corner));
  const path = `M0 0H${w}V${h}H0Z M${hole.map(([x, y]) => `${x} ${y}`).join("L")}Z`;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      data-guide="picture-crop-mask"
    >
      <path d={path} fill="black" fillRule="evenodd" />
    </svg>
  );
}

export function PictureTools({
  view,
  seriesId,
  controls,
  orientation,
  onPreview,
}: {
  view: ShapeView | null;
  seriesId: string;
  controls: boolean;
  orientation: (assetId: string) => number;
  /** Shows a transform other than the stored one while the reader crops (null: the stored one). */
  onPreview: (transform: PictureTransform | null) => void;
}) {
  const intl = useIntl();
  const layer = useShapeLayer();
  useRedraw(view);
  const [open, setOpen] = useState(false);
  const [cropping, setCropping] = useState(false);
  const [start, setStart] = useState<Vec2 | null>(null);
  const [end, setEnd] = useState<Vec2 | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const element = view?.viewport.element;

  const image = view?.image() ?? null;
  const picture = view !== null && !view.patient && image?.size !== undefined;
  const stored = image ? layer?.transform?.(image.assetId, image.frame) : undefined;
  const allowed =
    controls && layer?.setTransform !== undefined && layer.series === seriesId && picture;
  const imageKey = image ? `${image.assetId}|${image.frame}` : "";

  // Another image, or the tools put away, ends a crop in progress.
  useEffect(() => {
    setCropping(false);
    setFailed(false);
  }, [imageKey, open]);
  // The stored transform is read when cropping starts; storing the crop ends it.
  useEffect(() => {
    setStart(null);
    setEnd(null);
    onPreview(cropping ? uncropped(stored) : null);
  }, [cropping, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);
  useEffect(() => {
    if (!allowed) setOpen(false);
  }, [allowed]);

  const store = async (next: PictureTransform | null) => {
    const shown = view?.image();
    if (!layer?.setTransform || !shown) return;
    setBusy(true);
    setFailed(false);
    try {
      await layer.setTransform(
        seriesId,
        shown.assetId,
        shown.frame,
        next && !isIdentity(next) ? next : null,
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  // While cropping, the primary button drags the rectangle, before the viewer's own tools see it.
  const state = useRef({ view, stored, cropping });
  state.current = { view, stored, cropping };
  // `store` reads the current image through `view`, which the effect follows.
  useEffect(() => {
    if (!element || !cropping) return;
    let pressed: { at: Vec2; screen: [number, number] } | null = null;
    /** The canvas point (of the uncropped transform) under the pointer. */
    const canvasAt = (event: PointerEvent): Vec2 | null => {
      const now = state.current.view;
      const shown = now?.image();
      if (!now || !shown?.size) return null;
      const box = element.getBoundingClientRect();
      const world = now.viewport.canvasToWorld([
        event.clientX - box.left,
        event.clientY - box.top,
      ]) as unknown as Vec3;
      const pixel = shown.pixels.fromWorld([world[0] ?? 0, world[1] ?? 0, world[2] ?? 0]);
      const map = displayMap(
        uncropped(state.current.stored),
        shown.size,
        orientation(shown.assetId),
      );
      return map.toCanvas(pixel);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.isPrimary === false) return;
      const at = canvasAt(event);
      if (!at) return;
      event.preventDefault();
      event.stopPropagation();
      element.setPointerCapture?.(event.pointerId);
      pressed = { at, screen: [event.clientX, event.clientY] };
      setStart(at);
      setEnd(at);
    };
    const move = (event: PointerEvent) => {
      if (!pressed) return;
      event.stopPropagation();
      const at = canvasAt(event);
      if (at) setEnd(at);
    };
    const up = (event: PointerEvent) => {
      if (!pressed || event.button !== 0) return;
      event.stopPropagation();
      const { at, screen } = pressed;
      pressed = null;
      const to = canvasAt(event);
      const far = Math.hypot(event.clientX - screen[0], event.clientY - screen[1]) >= DRAG_PX;
      const shown = state.current.view?.image();
      if (!far || !to || !shown?.size) {
        setStart(null);
        setEnd(null);
        return;
      }
      const base = uncropped(state.current.stored);
      const next = cropped(base, displayMap(base, shown.size, orientation(shown.assetId)), at, to);
      if (next) void store(next).then(() => setCropping(false));
      else {
        setStart(null);
        setEnd(null);
      }
    };
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointermove", move, { capture: true });
    element.addEventListener("pointerup", up, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointermove", move, { capture: true });
      element.removeEventListener("pointerup", up, { capture: true });
    };
  }, [element, cropping, orientation]);

  if (!view || !image || !picture) return null;

  // The crop rectangle being dragged, on screen.
  const map = currentMap(image, uncropped(stored), orientation(image.assetId));
  const rectangle =
    cropping && start && end && map
      ? (
          [
            [start[0], start[1]],
            [end[0], start[1]],
            [end[0], end[1]],
            [start[0], end[1]],
          ] as const
        ).map((corner) => screenOf(view, image, map.fromCanvas(corner)))
      : null;
  const rotation = stored?.rotation ?? 0;
  // Shown from −180° to 180°, stored from 0° to 360°.
  const shownRotation = rotation > 180 ? rotation - 360 : rotation;

  return (
    <>
      {allowed && (
        <ToolbarGroup label={intl.formatMessage(messages.group)} data-guide="stack-picture">
          <ToggleButton
            aria-label={intl.formatMessage(messages.edit)}
            isSelected={open}
            onChange={(on) => {
              if (on) layer?.disarm();
              setOpen(on);
            }}
            className="px-2"
            data-guide="picture-edit"
          >
            <ImageUpscale aria-hidden className="size-4" />
          </ToggleButton>
        </ToolbarGroup>
      )}
      {rectangle && (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
          data-guide="picture-crop-rectangle"
        >
          <polygon
            points={rectangle.map(([x, y]) => `${x},${y}`).join(" ")}
            fill="none"
            stroke="#FFD60A"
            strokeWidth={2}
            strokeDasharray="6 3"
          />
        </svg>
      )}
      {open && allowed && (
        <div
          className="absolute end-2 top-2 flex max-w-80 flex-col gap-2 rounded-control border border-line bg-surface p-2 text-sm text-fg shadow"
          data-guide="picture-panel"
        >
          <p className="text-xs text-fg-muted">
            {intl.formatMessage(cropping ? messages.cropHint : messages.hint)}
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <IconButton
              icon={RotateCcwSquare}
              label={intl.formatMessage(messages.rotateLeft)}
              isDisabled={busy}
              onPress={() => void store(turned(stored, -90))}
              data-guide="picture-rotate-left"
            />
            <IconButton
              icon={RotateCwSquare}
              label={intl.formatMessage(messages.rotateRight)}
              isDisabled={busy}
              onPress={() => void store(turned(stored, 90))}
              data-guide="picture-rotate-right"
            />
            <IconButton
              icon={FlipHorizontal2}
              label={intl.formatMessage(messages.mirrorHorizontal)}
              isDisabled={busy}
              onPress={() => void store(mirrored(stored, "horizontal"))}
              data-guide="picture-mirror-horizontal"
            />
            <IconButton
              icon={FlipVertical2}
              label={intl.formatMessage(messages.mirrorVertical)}
              isDisabled={busy}
              onPress={() => void store(mirrored(stored, "vertical"))}
              data-guide="picture-mirror-vertical"
            />
            <ToggleButton
              aria-label={intl.formatMessage(messages.crop)}
              isSelected={cropping}
              isDisabled={busy}
              onChange={setCropping}
              className="px-2"
              data-guide="picture-crop"
            >
              <Crop aria-hidden className="size-4" />
            </ToggleButton>
          </div>
          <NumberField
            label={intl.formatMessage(messages.angle)}
            unit="°"
            minValue={-180}
            maxValue={180}
            step={0.5}
            value={shownRotation}
            isDisabled={busy}
            formatOptions={{ maximumFractionDigits: 3 }}
            onChange={(value) => {
              if (Number.isFinite(value) && value !== shownRotation) {
                void store(withRotation(stored, value));
              }
            }}
            data-guide="picture-angle"
          />
          {failed && (
            <p role="alert" className="text-xs text-danger">
              {intl.formatMessage(messages.failed)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {stored?.crop && (
              <Button
                isDisabled={busy}
                onPress={() => void store(uncropped(stored))}
                data-guide="picture-uncrop"
              >
                {intl.formatMessage(messages.uncrop)}
              </Button>
            )}
            {!isIdentity(stored) && (
              <Button isDisabled={busy} onPress={() => void store(null)} data-guide="picture-reset">
                {intl.formatMessage(messages.reset)}
              </Button>
            )}
            <Button onPress={() => setOpen(false)} data-guide="picture-close">
              {intl.formatMessage(messages.close)}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
