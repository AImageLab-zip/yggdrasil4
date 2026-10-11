/**
 * Known-length calibration of pictures (WP-83, Yggdrasil 3 parity P9): on an image without a
 * pixel spacing, the reader draws a line over an object of known length (a ruler, a coin) and
 * types its length; the image's millimetres per pixel go to the series' metadata through the
 * workspace (`ShapeLayer.calibrate`), and every measurement on the image uses it. The tool shows
 * only where the workspace lets the reader calibrate (members who may upload).
 */
import { Enums } from "@cornerstonejs/core";
import { Button, NumberField, ToggleButton } from "@yggdrasil/ui";
import { ToolbarGroup, useShapeLayer } from "@yggdrasil/viewer-shell";
import { Ruler } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import type { Vec3 } from "./geometry.ts";
import type { ShapeView } from "./ShapeOverlay.tsx";
import type { Vec2 } from "./shapes.ts";

const messages = defineMessages({
  group: { id: "calibration.group", defaultMessage: "Calibration" },
  calibrate: { id: "calibration.calibrate", defaultMessage: "Calibrate the image" },
  hint: {
    id: "calibration.hint",
    defaultMessage: "Draw a line over an object of known length: drag, or click both ends.",
  },
  length: { id: "calibration.length", defaultMessage: "Its length" },
  apply: { id: "calibration.apply", defaultMessage: "Set the scale" },
  remove: { id: "calibration.remove", defaultMessage: "Remove the calibration" },
  cancel: { id: "calibration.cancel", defaultMessage: "Cancel" },
  failed: {
    id: "calibration.failed",
    defaultMessage: "The calibration could not be stored. Try again.",
  },
});
const pixelsMessage = defineMessage<{ pixels: string }>({
  id: "calibration.pixels",
  defaultMessage: "The line is {pixels} px long.",
});
const scaleMessage = defineMessage<{ mm: string }>({
  id: "calibration.scale",
  defaultMessage: "Calibrated: {mm} mm per pixel",
});

/** A drag shorter than this (CSS pixels) is a click. */
const DRAG_PX = 3;

export function Calibration({
  view,
  seriesId,
  controls,
}: {
  view: ShapeView | null;
  seriesId: string;
  controls: boolean;
}) {
  const intl = useIntl();
  const layer = useShapeLayer();
  const [, setTick] = useState(0);
  const [active, setActive] = useState(false);
  const [first, setFirst] = useState<Vec2 | null>(null);
  const [line, setLine] = useState<readonly [Vec2, Vec2] | null>(null);
  const [length, setLength] = useState<number>(Number.NaN);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const element = view?.viewport.element;

  useEffect(() => {
    if (!element) return;
    const redraw = () => setTick((tick) => tick + 1);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    return () => element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
  }, [element]);

  const image = view?.image() ?? null;
  const picture = view?.millimetres?.() === false;
  const scale = image && picture ? layer?.calibration?.(image.assetId, image.frame) : undefined;
  const allowed =
    controls && layer?.calibrate !== undefined && layer.series === seriesId && image && picture;
  const imageKey = image ? `${image.assetId}|${image.frame}` : "";

  // Another image, or the tool put down, starts again.
  useEffect(() => {
    setFirst(null);
    setLine(null);
    setFailed(false);
  }, [imageKey, active]);

  // While active, the primary button draws the line, before the viewer's own tools see it.
  const state = useRef({ view, first, line, active });
  state.current = { view, first, line, active };
  useEffect(() => {
    if (!element || !active) return;
    let pressed: { at: Vec2; start: [number, number] } | null = null;
    const pixelAt = (event: PointerEvent): Vec2 | null => {
      const now = state.current.view;
      const shown = now?.image();
      if (!now || !shown) return null;
      const box = element.getBoundingClientRect();
      const world = now.viewport.canvasToWorld([
        event.clientX - box.left,
        event.clientY - box.top,
      ]) as unknown as Vec3;
      return shown.pixels.fromWorld([world[0] ?? 0, world[1] ?? 0, world[2] ?? 0]);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.isPrimary === false || state.current.line) return;
      const at = pixelAt(event);
      if (!at) return;
      event.preventDefault();
      event.stopPropagation();
      element.setPointerCapture?.(event.pointerId);
      pressed = { at, start: [event.clientX, event.clientY] };
    };
    const up = (event: PointerEvent) => {
      if (!pressed || event.button !== 0) return;
      event.stopPropagation();
      const { at, start } = pressed;
      pressed = null;
      const end = pixelAt(event);
      const far = Math.hypot(event.clientX - start[0], event.clientY - start[1]) >= DRAG_PX;
      const begin = state.current.first;
      if (far && end) setLine([at, end]);
      else if (begin) setLine([begin, at]);
      else setFirst(at);
    };
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointerup", up, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointerup", up, { capture: true });
    };
  }, [element, active]);

  if (!view || !image || !picture) return null;
  const pixels = line ? Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) : 0;
  const toCanvas = (p: Vec2): [number, number] => {
    const world = image.pixels.toWorld(p);
    const [x = 0, y = 0] = view.viewport.worldToCanvas([...world] as [number, number, number]);
    return [x, y];
  };
  const apply = async (value: number | null) => {
    if (!layer?.calibrate || !image) return;
    setBusy(true);
    setFailed(false);
    try {
      await layer.calibrate(seriesId, image.assetId, image.frame, line ?? [], value);
      setActive(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const ends = line ?? (first ? [first] : []);
  return (
    <>
      {allowed && (
        <ToolbarGroup label={intl.formatMessage(messages.group)} data-guide="stack-calibration">
          <ToggleButton
            aria-label={intl.formatMessage(messages.calibrate)}
            isSelected={active}
            onChange={(on) => {
              // The drawing tools give the primary button back while the line is drawn.
              if (on) layer?.disarm();
              setActive(on);
            }}
            className="px-2"
            data-guide="calibrate"
          >
            <Ruler aria-hidden className="size-4" />
          </ToggleButton>
        </ToolbarGroup>
      )}
      {active && ends.length > 0 && (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
          data-guide="calibration-line"
        >
          {line && (
            <line
              x1={toCanvas(line[0])[0]}
              y1={toCanvas(line[0])[1]}
              x2={toCanvas(line[1])[0]}
              y2={toCanvas(line[1])[1]}
              stroke="#FFD60A"
              strokeWidth={2}
              strokeDasharray="6 3"
            />
          )}
          {ends.map((p, i) => (
            <circle key={i} cx={toCanvas(p)[0]} cy={toCanvas(p)[1]} r={3.5} fill="#FFD60A" />
          ))}
        </svg>
      )}
      {active && allowed && (
        <div
          className="absolute start-2 top-2 flex max-w-72 flex-col gap-2 rounded-control border border-line bg-surface p-2 text-sm text-fg shadow"
          data-guide="calibration-panel"
        >
          <p className="text-xs text-fg-muted">
            {line
              ? intl.formatMessage(pixelsMessage, {
                  pixels: intl.formatNumber(pixels, { maximumFractionDigits: 1 }),
                })
              : intl.formatMessage(messages.hint)}
          </p>
          {line && (
            <NumberField
              label={intl.formatMessage(messages.length)}
              unit="mm"
              minValue={0}
              value={length}
              onChange={setLength}
              onTyping={(value) => setLength(value ?? Number.NaN)}
              data-guide="calibration-length"
            />
          )}
          {failed && (
            <p role="alert" className="text-xs text-danger">
              {intl.formatMessage(messages.failed)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {line && (
              <Button
                variant="primary"
                isDisabled={busy || !(length > 0) || pixels === 0}
                onPress={() => void apply(length)}
                data-guide="calibration-apply"
              >
                {intl.formatMessage(messages.apply)}
              </Button>
            )}
            {scale !== undefined && (
              <Button
                isDisabled={busy}
                onPress={() => void apply(null)}
                data-guide="calibration-remove"
              >
                {intl.formatMessage(messages.remove)}
              </Button>
            )}
            <Button onPress={() => setActive(false)} data-guide="calibration-cancel">
              {intl.formatMessage(messages.cancel)}
            </Button>
          </div>
        </div>
      )}
      {scale !== undefined && (
        <p
          className="pointer-events-none absolute start-2 bottom-8 font-mono text-xs text-white/85 [text-shadow:0_0_2px_black]"
          data-guide="calibration-scale"
        >
          {intl.formatMessage(scaleMessage, {
            mm: intl.formatNumber(scale, { maximumSignificantDigits: 4 }),
          })}
        </p>
      )}
    </>
  );
}
