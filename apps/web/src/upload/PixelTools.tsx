/**
 * The review's pixel tools (spec §7 step 4, WP-93), per series whose pixels can be previewed: a
 * picture of one of its images, text Tesseract finds in it highlighted, and rectangles that are
 * blacked out in every image of the series before it is encrypted. The picture and the text stay
 * in this page's memory (a canvas), never in a Blob or URL; the masks are part of the upload plan.
 */
import type { PixelMask, PixelPreview } from "@yggdrasil/plugin-api";
import { Button, IconButton, NumberField } from "@yggdrasil/ui";
import { ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { clipped, MAX_MASKS, masksOfWords, type TextBox, withMasks } from "./pixels.ts";

const messages = defineMessages({
  title: { id: "upload.pixels.title", defaultMessage: "Check pixels: find text and mask it" },
  loading: { id: "upload.pixels.loading", defaultMessage: "Reading the pixels…" },
  noPreview: {
    id: "upload.pixels.noPreview",
    defaultMessage: "No preview of these pixels here. Check them in another viewer.",
  },
  find: { id: "upload.pixels.find", defaultMessage: "Find text" },
  finding: { id: "upload.pixels.finding", defaultMessage: "Finding text…" },
  maskText: { id: "upload.pixels.maskText", defaultMessage: "Mask the text found" },
  add: { id: "upload.pixels.add", defaultMessage: "Add a mask" },
  intro: {
    id: "upload.pixels.intro",
    defaultMessage:
      "Masks black out their rectangles in every image of this series before it is encrypted. Drag on the picture to draw one. Text finding can miss text: check the picture yourself.",
  },
  compressed: {
    id: "upload.pixels.compressed",
    defaultMessage:
      "These pixels are compressed (JPEG, HEIC or compressed DICOM): masking them would encode them again. Convert the files to PNG or uncompressed DICOM to mask them, or leave the series out.",
  },
  layout: {
    id: "upload.pixels.layout",
    defaultMessage:
      "Masks do not handle this pixel layout (palette, subsampled colour, interlaced or animated PNG, fewer than 8 bits). Convert the files to mask them, or leave the series out.",
  },
  previous: { id: "upload.pixels.previous", defaultMessage: "Previous image" },
  next: { id: "upload.pixels.next", defaultMessage: "Next image" },
  remove: { id: "upload.pixels.remove", defaultMessage: "Remove this mask" },
  left: { id: "upload.pixels.left", defaultMessage: "Left" },
  top: { id: "upload.pixels.top", defaultMessage: "Top" },
  width: { id: "upload.pixels.width", defaultMessage: "Width" },
  height: { id: "upload.pixels.height", defaultMessage: "Height" },
  picture: {
    id: "upload.pixels.picture",
    defaultMessage: "The image's pixels, with text found outlined and masks in black",
  },
});

const imageMessage = defineMessage<{ n: number; count: number; width: number; height: number }>({
  id: "upload.pixels.image",
  defaultMessage: "Image {n} of {count} · {width} × {height} pixels",
});
const foundMessage = defineMessage<{ count: number }>({
  id: "upload.pixels.found",
  defaultMessage:
    "{count, plural, =0 {No text found in this image.} one {Text found in # place, outlined:} other {Text found in # places, outlined:}}",
});
const masksMessage = defineMessage<{ count: number; max: number }>({
  id: "upload.pixels.masks",
  defaultMessage:
    "{count, plural, =0 {No masks} one {# mask, in every image of the series} other {# masks, in every image of the series}} (at most {max}).",
});
const maskMessage = defineMessage<{ n: number }>({
  id: "upload.pixels.mask",
  defaultMessage: "Mask {n}",
});

type Loaded =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: unknown }
  | { readonly state: "ready"; readonly preview: PixelPreview };

type Ocr =
  | { readonly state: "idle" }
  | { readonly state: "running" }
  | { readonly state: "done"; readonly words: readonly TextBox[] }
  | { readonly state: "failed"; readonly error: unknown };

export interface PixelToolsProps {
  /** How many images (assets) the series has. */
  readonly images: number;
  readonly masks: readonly PixelMask[];
  readonly onMasks: (masks: readonly PixelMask[]) => void;
  /** A picture of image `index`'s pixels. */
  readonly preview: (index: number) => Promise<PixelPreview>;
  /** The words in a picture. */
  readonly findText: (preview: PixelPreview) => Promise<TextBox[]>;
}

/** The picture on a canvas, with the words and masks drawn over it in an SVG of its pixels. */
function Picture({
  preview,
  words,
  masks,
  onDraw,
}: {
  readonly preview: PixelPreview;
  readonly words: readonly TextBox[];
  readonly masks: readonly PixelMask[];
  readonly onDraw?: (mask: PixelMask) => void;
}) {
  const intl = useIntl();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number }>();
  const { width, height } = preview;

  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.putImageData(new ImageData(new Uint8ClampedArray(preview.rgba), width, height), 0, 0);
  }, [preview, width, height]);

  const pixelAt = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, ((event.clientX - box.left) / box.width) * width)),
      y: Math.max(0, Math.min(height, ((event.clientY - box.top) / box.height) * height)),
    };
  };
  const dragged = drag && {
    x: Math.min(drag.x0, drag.x1),
    y: Math.min(drag.y0, drag.y1),
    width: Math.abs(drag.x1 - drag.x0),
    height: Math.abs(drag.y1 - drag.y0),
  };
  const stroke = Math.max(1, Math.round(Math.max(width, height) / 300));

  return (
    <div
      className="relative w-full max-w-xl self-start overflow-hidden rounded-control border border-line bg-black"
      role="img"
      aria-label={intl.formatMessage(messages.picture)}
      data-guide="pixels-picture"
    >
      <canvas ref={canvas} width={width} height={height} className="block h-auto w-full" />
      <svg
        aria-hidden
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className={`absolute inset-0 size-full ${onDraw ? "cursor-crosshair touch-none" : ""}`}
        onPointerDown={(event) => {
          if (!onDraw || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const { x, y } = pixelAt(event);
          setDrag({ x0: x, y0: y, x1: x, y1: y });
        }}
        onPointerMove={(event) => {
          if (!drag) return;
          const { x, y } = pixelAt(event);
          setDrag({ ...drag, x1: x, y1: y });
        }}
        onPointerUp={() => {
          if (dragged && onDraw) {
            const mask = clipped(dragged, width, height);
            if (mask && mask.width >= 1 && mask.height >= 1) onDraw(mask);
          }
          setDrag(undefined);
        }}
        onPointerCancel={() => setDrag(undefined)}
        data-guide="pixels-overlay"
      >
        {masks.map((mask) => (
          <rect
            key={`${mask.x} ${mask.y} ${mask.width} ${mask.height}`}
            {...mask}
            className="fill-black stroke-[#FFB224]"
            strokeWidth={stroke}
            data-guide="pixels-mask-rect"
          />
        ))}
        {words.map((word) => (
          <rect
            key={`${word.line} ${word.x} ${word.y}`}
            x={word.x}
            y={word.y}
            width={word.width}
            height={word.height}
            className="fill-[#FFB224]/25 stroke-[#FFB224]"
            strokeWidth={stroke}
            data-guide="pixels-text-box"
          />
        ))}
        {dragged && (
          <rect {...dragged} className="fill-black/60 stroke-white" strokeWidth={stroke} />
        )}
      </svg>
    </div>
  );
}

/** One mask's bounds, edited in place (each change is the plan's at once). */
function MaskFields({
  n,
  mask,
  onChange,
  onRemove,
}: {
  readonly n: number;
  readonly mask: PixelMask;
  readonly onChange: (mask: PixelMask) => void;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  const field = (key: keyof PixelMask, label: string, min: number) => (
    <NumberField
      label={label}
      value={mask[key]}
      minValue={min}
      maxValue={65_535}
      step={1}
      className="w-28"
      onChange={(value) => {
        if (Number.isInteger(value) && value >= min) onChange({ ...mask, [key]: value });
      }}
    />
  );
  return (
    <li
      className="flex flex-wrap items-end gap-2"
      aria-label={intl.formatMessage(maskMessage, { n })}
      data-guide="pixels-mask"
    >
      <span className="self-center text-sm font-medium">
        {intl.formatMessage(maskMessage, { n })}
      </span>
      {field("x", intl.formatMessage(messages.left), 0)}
      {field("y", intl.formatMessage(messages.top), 0)}
      {field("width", intl.formatMessage(messages.width), 1)}
      {field("height", intl.formatMessage(messages.height), 1)}
      <IconButton
        label={intl.formatMessage(messages.remove)}
        icon={Trash2}
        onPress={onRemove}
        data-guide="pixels-mask-remove"
      />
    </li>
  );
}

/** The open tools: picture, text finding and masks. */
function Tools({ images, masks, onMasks, preview, findText }: PixelToolsProps) {
  const intl = useIntl();
  const [index, setIndex] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [ocr, setOcr] = useState<Ocr>({ state: "idle" });
  const current = useRef(preview);
  current.current = preview;

  useEffect(() => {
    let live = true;
    setLoaded({ state: "loading" });
    setOcr({ state: "idle" });
    current
      .current(index)
      .then((result) => live && setLoaded({ state: "ready", preview: result }))
      .catch((error: unknown) => live && setLoaded({ state: "failed", error }));
    return () => {
      live = false;
    };
  }, [index]);

  const ready = loaded.state === "ready" ? loaded.preview : undefined;
  const maskable = ready !== undefined && ready.maskProblem === undefined;
  const words = ocr.state === "done" ? ocr.words : [];
  const add = (added: readonly PixelMask[]) => onMasks(withMasks(masks, added));

  async function find() {
    if (!ready) return;
    setOcr({ state: "running" });
    try {
      setOcr({ state: "done", words: await findText(ready) });
    } catch (error) {
      setOcr({ state: "failed", error });
    }
  }

  return (
    <div className="mt-2 flex flex-col gap-3">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.intro} />
      </p>
      {images > 1 && (
        <div className="flex items-center gap-2" data-guide="pixels-image">
          <IconButton
            label={intl.formatMessage(messages.previous)}
            icon={ChevronLeft}
            isDisabled={index === 0}
            onPress={() => setIndex(index - 1)}
          />
          <IconButton
            label={intl.formatMessage(messages.next)}
            icon={ChevronRight}
            isDisabled={index >= images - 1}
            onPress={() => setIndex(index + 1)}
          />
          {ready && (
            <span className="text-sm">
              {intl.formatMessage(imageMessage, {
                n: index + 1,
                count: images,
                width: ready.width,
                height: ready.height,
              })}
            </span>
          )}
        </div>
      )}
      {loaded.state === "loading" && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {loaded.state === "failed" && (
        <p className="text-sm text-fg-muted" data-guide="pixels-no-preview">
          {(loaded.error as { code?: string }).code === "no-preview" ? (
            <FormattedMessage {...messages.noPreview} />
          ) : (
            errorMessage(intl, loaded.error)
          )}
        </p>
      )}
      {ready && (
        <>
          <Picture
            preview={ready}
            words={words}
            masks={maskable ? masks : []}
            {...(maskable ? { onDraw: (mask: PixelMask) => add([mask]) } : {})}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onPress={() => void find()}
              isDisabled={ocr.state === "running"}
              data-guide="pixels-find"
            >
              <FormattedMessage {...messages.find} />
            </Button>
            {maskable && (
              <>
                <Button
                  onPress={() => add(masksOfWords(words, ready.width, ready.height))}
                  isDisabled={words.length === 0 || masks.length >= MAX_MASKS}
                  data-guide="pixels-mask-text"
                >
                  <FormattedMessage {...messages.maskText} />
                </Button>
                <Button
                  onPress={() =>
                    add([
                      {
                        x: 0,
                        y: 0,
                        width: ready.width,
                        height: Math.max(1, Math.round(ready.height / 10)),
                      },
                    ])
                  }
                  isDisabled={masks.length >= MAX_MASKS}
                  data-guide="pixels-add"
                >
                  <FormattedMessage {...messages.add} />
                </Button>
              </>
            )}
          </div>
          <div
            role="status"
            className="text-sm"
            data-guide="pixels-ocr"
            data-state={ocr.state}
            data-count={ocr.state === "done" ? ocr.words.length : undefined}
          >
            {ocr.state === "running" && <FormattedMessage {...messages.finding} />}
            {ocr.state === "failed" && (
              <span className="text-error-fg">{errorMessage(intl, ocr.error)}</span>
            )}
            {ocr.state === "done" && (
              <>
                {intl.formatMessage(foundMessage, { count: words.length })}{" "}
                {words.length > 0 && (
                  <span className="break-words font-mono text-xs">
                    {words.map(({ text }) => text).join(" ")}
                  </span>
                )}
              </>
            )}
          </div>
          {ready.maskProblem ? (
            <p
              className="rounded-control border border-warn/40 bg-warn/10 p-2 text-sm"
              data-guide="pixels-mask-problem"
              data-problem={ready.maskProblem}
            >
              <FormattedMessage {...messages[ready.maskProblem]} />
            </p>
          ) : (
            <div className="flex flex-col gap-2" data-guide="pixels-masks">
              <p className="text-sm">
                {intl.formatMessage(masksMessage, { count: masks.length, max: MAX_MASKS })}
              </p>
              {masks.length > 0 && (
                <ul className="flex flex-col gap-2">
                  {masks.map((mask, i) => (
                    <MaskFields
                      key={i}
                      n={i + 1}
                      mask={mask}
                      onChange={(changed) =>
                        onMasks(masks.map((other, j) => (j === i ? changed : other)))
                      }
                      onRemove={() => onMasks(masks.filter((_, j) => j !== i))}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The pixel tools of one series, in a disclosure: nothing is read until it is opened. A series
 * with masks opens with them shown.
 */
export function PixelTools(props: PixelToolsProps) {
  const [open, setOpen] = useState(props.masks.length > 0);
  return (
    <details
      className="text-sm"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-guide="upload-review-pixels"
      data-masks={props.masks.length}
    >
      <summary className="cursor-pointer rounded-control font-medium outline-none focus-visible:focus-ring">
        <FormattedMessage {...messages.title} />
      </summary>
      {open && <Tools {...props} />}
    </details>
  );
}
