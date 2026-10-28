/**
 * A labelmap task in the task panel (spec §6, §12): its labels arm the brush (digits pick them,
 * B arms the task), the brush's mode (paint, threshold, erase, grow, and lasso, rectangle and
 * circle fills), its diameter in millimetres
 * and the value range of the threshold brush and of region growing, slice
 * interpolation, and how far the reader's mask is saved. Processor proposals for the target, and
 * in a correction stage the readers' masks, can be shown in the viewer and taken as the start of
 * the reader's own mask, in the task's lists (`Proposals`). The mask itself is
 * painted in the volume viewer. Masks of asset-level tasks lie on one image and are
 * painted in the stack viewer, with the brush sized in millimetres, or in pixels on
 * images without a pixel spacing. Every mask shown lists its segments; the reader hides their own
 * and sets how opaque masks are drawn, and shows or hides each label at its own opacity.
 */
import { useAnnotationServices } from "@yggdrasil/plugin-api";
import type { Name, Task } from "@yggdrasil/specs";
import {
  Button,
  Checkbox,
  Kbd,
  NumberField,
  Slider,
  ToggleButton,
  ToggleButtonGroup,
} from "@yggdrasil/ui";
import { isFillMode } from "@yggdrasil/viewer-shell";
import { Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { useProposerName } from "../processors/names.tsx";
import type { OpenedAnnotation, Target } from "./api.ts";
import { useAssist } from "./assist.ts";
import { MODE_KEYS, SMART_SEGMENT_KEY } from "./keys.ts";
import { LabelColoursButton, LabelSwatchButton } from "./LabelColourPicker.tsx";
import { LabelDisplayButton } from "./LabelDisplay.tsx";
import {
  BRUSH_MODES,
  BRUSH_SIZES,
  type LabelmapTask,
  type WorkspaceLabelmaps,
} from "./labelmaps.ts";
import type { ProposalsProps } from "./Proposals.tsx";
import { smartSegmentMessages } from "./SmartSegment.tsx";
import { type AnnotationSession, editable, type SlotState } from "./session.ts";

const messages = defineMessages({
  hint: {
    id: "labelmap.hint",
    defaultMessage: "Pick a label, then paint on the volume. Pick it again to put the brush down.",
  },
  missing: { id: "labelmap.missing", defaultMessage: "Paint the mask first." },
  mode: { id: "labelmap.mode", defaultMessage: "Brush" },
  brush: { id: "labelmap.mode.brush", defaultMessage: "Paint" },
  threshold: { id: "labelmap.mode.threshold", defaultMessage: "Threshold" },
  eraser: { id: "labelmap.mode.eraser", defaultMessage: "Erase" },
  grow: { id: "labelmap.mode.grow", defaultMessage: "Grow" },
  lasso: { id: "labelmap.mode.lasso", defaultMessage: "Lasso" },
  rectangle: { id: "labelmap.mode.rectangle", defaultMessage: "Rectangle" },
  circle: { id: "labelmap.mode.circle", defaultMessage: "Circle" },
  fillHelp: {
    id: "labelmap.fillHelp",
    defaultMessage:
      "Drag on the image to draw the outline: around the region (lasso), corner to corner (rectangle) or from the centre (circle). Releasing fills it with the label.",
  },
  size: { id: "labelmap.size", defaultMessage: "Brush diameter" },
  from: { id: "labelmap.from", defaultMessage: "From value" },
  to: { id: "labelmap.to", defaultMessage: "To value" },
  thresholdHelp: {
    id: "labelmap.thresholdHelp",
    defaultMessage: "Paints only where the image's value lies in this range.",
  },
  growHelp: {
    id: "labelmap.growHelp",
    defaultMessage:
      "A press fills the region connected to that point whose values lie in this range.",
  },
  grow3d: { id: "labelmap.grow3d", defaultMessage: "Grow in 3D, within the brush diameter" },
  growSlice: {
    id: "labelmap.growSlice",
    defaultMessage: "Otherwise the region grows in the slice pressed.",
  },
  follow: { id: "labelmap.follow", defaultMessage: "Move the other planes to each stroke" },
  interpolate: { id: "labelmap.interpolate", defaultMessage: "Interpolate slices" },
  nothingToInterpolate: {
    id: "labelmap.nothingToInterpolate",
    defaultMessage: "Paint the label on two slices with a gap between them first.",
  },
  interpolated: { id: "labelmap.interpolated", defaultMessage: "Slices interpolated." },
  framesInterpolated: { id: "labelmap.framesInterpolated", defaultMessage: "Frames interpolated." },
  nothingToInterpolateFrames: {
    id: "labelmap.nothingToInterpolateFrames",
    defaultMessage:
      "Paint the label on this frame and on the earlier one, with annotated frames between them, first.",
  },
  openVolume: {
    id: "labelmap.openVolume",
    defaultMessage: "Open this series in a volume layout to paint its mask.",
  },
  notVolume: {
    id: "labelmap.notVolume",
    defaultMessage: "This series is not one regular volume, so it cannot be segmented.",
  },
  hintImage: {
    id: "labelmap.hintImage",
    defaultMessage: "Pick a label, then paint on the image. Pick it again to put the brush down.",
  },
  sizePixels: {
    id: "labelmap.sizePixels",
    defaultMessage: "This image has no pixel spacing, so the brush diameter is in pixels.",
  },
  sizeUnknown: {
    id: "labelmap.sizeUnknown",
    defaultMessage: "This image's size is not known, so its masks cannot be shown.",
  },
  openImage: {
    id: "labelmap.openImage",
    defaultMessage: "Open this image's series to show its masks.",
  },
  showMine: { id: "labelmap.showMine", defaultMessage: "Show my mask" },
  hintFrame: {
    id: "labelmap.hintFrame",
    defaultMessage:
      "Pick a label, then paint on this frame. Each annotated frame has its own mask. Pick the label again to put the brush down.",
  },
  offFrame: {
    id: "labelmap.offFrame",
    defaultMessage: "Masks go on annotated frames only: step to one with Page Up or Page Down.",
  },
  frames: { id: "labelmap.frames", defaultMessage: "Frames with a mask" },
  noFrames: { id: "labelmap.noFrames", defaultMessage: "No frame has a mask yet." },
  opacity: { id: "labelmap.opacity", defaultMessage: "Mask opacity" },
  noSegments: { id: "labelmap.noSegments", defaultMessage: "Nothing segmented." },
  unknownLabel: { id: "labelmap.unknownLabel", defaultMessage: "Unknown label" },
  none: { id: "labelmap.none", defaultMessage: "No mask yet." },
  show: { id: "labelmap.show", defaultMessage: "Show" },
  edit: { id: "labelmap.edit", defaultMessage: "Start from this" },
  changed: {
    id: "labelmap.conflict.changed",
    defaultMessage: "This mask was changed in another tab or on another device.",
  },
  reader: { id: "labelmap.reader", defaultMessage: "a reader" },
  deleted: {
    id: "labelmap.conflict.deleted",
    defaultMessage: "This mask was deleted in another tab or on another device.",
  },
  keepMine: { id: "labelmap.keepMine", defaultMessage: "Keep mine" },
  useSaved: { id: "labelmap.useSaved", defaultMessage: "Use the saved one" },
});
const unreadable = defineMessage<{ code: string }>({
  id: "labelmap.unreadable",
  defaultMessage: "The saved mask cannot be read ({code}).",
});
const unreadableOffline = defineMessage({
  id: "labelmap.unreadableOffline",
  defaultMessage: "The saved mask cannot be downloaded while offline. It is tried again.",
});
const onFrame = defineMessage<{ frame: number }>({
  id: "labelmap.onFrame",
  defaultMessage: "Mask of frame {frame}",
});
const frameButton = defineMessage<{ frame: number }>({
  id: "labelmap.frameButton",
  defaultMessage: "Frame {frame}",
});
const copyFrame = defineMessage<{ frame: number }>({
  id: "labelmap.copyFrame",
  defaultMessage: "Copy the mask of frame {frame}",
});
const copiedFrame = defineMessage<{ frame: number }>({
  id: "labelmap.undo.copyFrame",
  defaultMessage: "Copy the mask of frame {frame}",
});
const interpolateFrames = defineMessage<{ frame: number }>({
  id: "labelmap.interpolateFrames",
  defaultMessage: "Interpolate from frame {frame}",
});
const interpolatedFrames = defineMessage<{ label: string; frame: number }>({
  id: "labelmap.undo.interpolateFrames",
  defaultMessage: "Interpolate {label} from frame {frame}",
});
const startFramesMessage = defineMessage<{ count: number }>({
  id: "labelmap.startFrames",
  defaultMessage: "Start from this job's masks on {count, plural, one {# frame} other {# frames}}",
});
const showProposal = defineMessage<{ name: string }>({
  id: "labelmap.showProposal",
  defaultMessage: "Show the proposal of {name}",
});

/** Number keys reach ten labels: 1–9, then 0. */
const digit = (index: number) => (index < 9 ? String(index + 1) : index === 9 ? "0" : undefined);

export interface LabelmapTaskFieldProps {
  /** For the label colours chosen on this device. */
  projectId: string;
  task: Task;
  /** The section's target: the series (volume masks) or an image of it (2D masks). */
  target: Target;
  entry: LabelmapTask;
  /** The reader's slot of the task on the section's target. */
  slotKey: string;
  state: SlotState | undefined;
  labelmaps: WorkspaceLabelmaps;
  session: AnnotationSession;
  canWrite: boolean;
  required: boolean;
  /** Says why the task is not answered, once the reader tried to submit. */
  missing: boolean;
  /** Digits pick this task's labels. */
  active: boolean;
  /** Processor proposals of the task on the target, and the readers' masks it corrects. */
  proposals: readonly OpenedAnnotation[];
  /**
   * The task's lists of them (one card each), given the field's own controls of each: Show,
   * Start from this, and the segments of one shown.
   */
  renderProposals: (extra: Pick<ProposalsProps, "actions" | "details">) => ReactNode;
  text: (name: Name) => string;
  /**
   * A video's frames' masks: the annotated frame on screen, whose mask `slotKey` is, or
   * null when the player is on no annotated frame. Undefined for other tasks.
   */
  frame?: number | null;
  /** With `frame`: the frames the reader has masks of, with their slot keys, in order. */
  frames?: readonly { readonly frame: number; readonly key: string }[];
  /**
   * With `frame`: a processor proposal's job's masks on the frames the reader has none of yet
   * (a propagation), each with the slot it would start.
   */
  jobFrames?: (proposal: OpenedAnnotation) => readonly JobFrame[];
}

/** A propagation's mask on a frame, and the reader's slot of that frame it would start. */
export interface JobFrame {
  readonly frame: number;
  readonly key: string;
  readonly proposal: OpenedAnnotation;
}

export function LabelmapTaskField({
  projectId,
  task,
  target,
  entry,
  slotKey,
  state,
  labelmaps,
  session,
  canWrite,
  required,
  missing,
  active,
  proposals,
  renderProposals,
  text,
  frame,
  frames = [],
  jobFrames,
}: LabelmapTaskFieldProps) {
  const intl = useIntl();
  const { media } = useAnnotationServices();
  const framed = frame !== undefined;
  const proposer = useProposerName();
  const [note, setNote] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // Smart segment, when an interactive processor is bound to the task: a mode next to the
  // brush's, whose label the label buttons pick while it is armed.
  const assist = useAssist();
  const smart = assist !== null && target.kind === "series" && assist.offers(task.id);
  const smartOn = assist?.on?.taskId === task.id ? assist.on : null;
  const armed = smartOn
    ? smartOn.labelId
    : labelmaps.tool?.taskId === task.id
      ? labelmaps.tool.labelId
      : null;
  const armedLabel = entry.labels.find(({ id }) => id === armed);
  const armedName = armedLabel ? text(armedLabel.name) : "";
  const { brush, geometry, store } = labelmaps;
  const working = store.state(slotKey);
  const loadError = store.loadError(slotKey);
  const onSeries = task.level === "series";
  // Where masks of the target lie, once known: the volume, or the image's pixel grid.
  const on = labelmaps.geometryOf(target);
  const canPaint =
    canWrite &&
    (onSeries ? geometry !== undefined && geometry !== null : on !== undefined && on !== null);
  const writable = canPaint && frame !== null && state !== undefined && editable(state);
  const millimetres = labelmaps.millimetres(target);

  let place: string | null = null;
  if (!onSeries) {
    if (on === null) place = intl.formatMessage(messages.sizeUnknown);
    else if (on === undefined) place = intl.formatMessage(messages.openImage);
    else if (frame === null && canWrite) place = intl.formatMessage(messages.offFrame);
  } else if (geometry === undefined) place = intl.formatMessage(messages.openVolume);
  else if (geometry === null) place = intl.formatMessage(messages.notVolume);
  const hasMask = state?.value !== undefined || working !== undefined;
  const anyShown = proposals.some((proposal) => labelmaps.shown.has(proposal.row.id));
  // A video's: the reader's mask of the nearest earlier frame, to copy onto this one.
  const previous =
    framed && frame !== null && writable
      ? frames.filter((item) => item.frame < frame).at(-1)
      : undefined;
  const [copying, setCopying] = useState(false);
  // Frames of a propagation being started, one after the other.
  const [startingFrames, setStartingFrames] = useState(false);
  const startFrames = async (items: readonly JobFrame[]) => {
    setStartError(null);
    setStartingFrames(true);
    try {
      await labelmaps.startFrames(items);
    } catch (error: unknown) {
      setStartError(errorMessage(intl, error));
    } finally {
      setStartingFrames(false);
    }
  };
  /** A body's segments with the task's colours and names. */
  const segmentsOf = (body: object | undefined) =>
    body === undefined
      ? []
      : entry.type.labelmap.segments(body as never).map(({ value, label }) => {
          const known = entry.labels.find(({ id }) => id === label);
          return {
            value,
            label,
            known: known !== undefined,
            color: known?.color ?? "#9A9A9A",
            name: known ? text(known.name) : intl.formatMessage(messages.unknownLabel),
          };
        });
  const segmentList = (body: object | undefined, guide: string) => {
    const segments = segmentsOf(body);
    if (segments.length === 0) {
      return (
        <p className="text-xs text-fg-muted" data-guide={guide}>
          {intl.formatMessage(messages.noSegments)}
        </p>
      );
    }
    return (
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs" data-guide={guide}>
        {segments.map((segment) => (
          <li key={segment.value} className="flex items-center" data-label={segment.label}>
            {segment.known ? (
              <LabelSwatchButton
                projectId={projectId}
                taskId={task.id}
                labels={entry.labels}
                text={text}
                labelId={segment.label}
                color={segment.color}
                name={segment.name}
              />
            ) : (
              <span
                aria-hidden
                className="me-1.5 inline-block size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: segment.color }}
              />
            )}
            {segment.name}
          </li>
        ))}
      </ul>
    );
  };

  const range = brush.range;
  const filling = isFillMode(brush.mode);
  const fromNumber = (value: number) => (Number.isFinite(value) ? value : undefined);

  return (
    <div
      className="flex flex-col gap-2"
      data-guide="labelmap-task"
      // The reader's working copy: held (painting can start), not readable, or still loading.
      data-mask={working ? "ready" : loadError ? "error" : "loading"}
    >
      <div className="flex items-start gap-1">
        <ToggleButtonGroup
          className="min-w-0 flex-1"
          label={text(task.name)}
          isRequired={required}
          description={
            writable
              ? intl.formatMessage(
                  onSeries ? messages.hint : framed ? messages.hintFrame : messages.hintImage,
                )
              : undefined
          }
          errorMessage={missing ? intl.formatMessage(messages.missing) : undefined}
          selectionMode="single"
          selectedKeys={armed ? [armed] : []}
          isDisabled={!writable}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            if (smartOn) {
              if (key === undefined) assist?.disarm();
              else assist?.setLabel(String(key));
            } else if (key === undefined) labelmaps.disarm();
            else labelmaps.arm(task.id, String(key));
          }}
          data-guide="labelmap-labels"
        >
          {entry.labels.map((label, index) => (
            <ToggleButton
              key={label.id}
              id={label.id}
              className="gap-1.5 px-2 text-xs"
              data-guide={`labelmap-label-${label.id}`}
            >
              <span
                aria-hidden
                className="inline-block size-2.5 rounded-full"
                style={{ backgroundColor: label.color }}
              />
              {text(label.name)}
              {active && digit(index) && (
                <Kbd aria-hidden className="ms-1">
                  {digit(index)}
                </Kbd>
              )}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <LabelDisplayButton
          taskId={task.id}
          labels={entry.labels}
          text={text}
          display={labelmaps.labelDisplay}
          setDisplay={labelmaps.setLabelDisplay}
        />
        <LabelColoursButton
          projectId={projectId}
          taskId={task.id}
          labels={entry.labels}
          text={text}
        />
      </div>
      {place && (
        <p className="text-xs text-fg-muted" data-guide="labelmap-unavailable">
          {place}
        </p>
      )}
      {framed && (
        <div className="flex flex-col gap-1" data-guide="labelmap-frames">
          {frame !== null && (
            <p className="text-xs font-medium" data-guide="labelmap-frame">
              {intl.formatMessage(onFrame, { frame: frame + 1 })}
            </p>
          )}
          {frames.length === 0 ? (
            <p className="text-xs text-fg-muted">{intl.formatMessage(messages.noFrames)}</p>
          ) : (
            <ul className="flex flex-wrap gap-1" aria-label={intl.formatMessage(messages.frames)}>
              {frames.map((item) => (
                <li key={item.key}>
                  <Button
                    className="px-2 text-xs"
                    isDisabled={!media}
                    aria-current={item.frame === frame || undefined}
                    onPress={() => media?.seek(item.frame)}
                    data-guide="labelmap-frame-seek"
                    data-frame={item.frame}
                  >
                    {intl.formatMessage(frameButton, { frame: item.frame + 1 })}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {previous && (
            <Button
              className="self-start text-xs"
              isDisabled={copying}
              onPress={() => {
                setCopying(true);
                const label = intl.formatMessage(copiedFrame, { frame: previous.frame + 1 });
                void labelmaps
                  .copyFrame(slotKey, previous.key, label)
                  .finally(() => setCopying(false));
              }}
              data-guide="labelmap-copy-frame"
            >
              <Copy aria-hidden />
              {intl.formatMessage(copyFrame, { frame: previous.frame + 1 })}
            </Button>
          )}
        </div>
      )}
      {writable && (
        <div className="flex flex-col gap-2 rounded-control border border-line p-2">
          <ToggleButtonGroup
            label={intl.formatMessage(messages.mode)}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[smartOn ? "smart" : brush.mode]}
            onSelectionChange={(keys) => {
              const [key] = [...keys];
              const mode = BRUSH_MODES.find((known) => known === key);
              if (key === "smart") {
                assist?.arm(task.id, armed ?? undefined);
              } else if (mode) {
                labelmaps.setBrush({ mode });
                // From smart segment, the brush takes over with the same label.
                if (smartOn) labelmaps.arm(task.id, smartOn.labelId, mode);
              }
            }}
            data-guide="labelmap-mode"
          >
            {BRUSH_MODES.map((mode) => (
              <ToggleButton
                key={mode}
                id={mode}
                className="gap-1.5 px-2 text-xs"
                data-guide={`labelmap-mode-${mode}`}
              >
                {intl.formatMessage(messages[mode])}
                <Kbd aria-hidden>{MODE_KEYS[mode].toUpperCase()}</Kbd>
              </ToggleButton>
            ))}
            {smart && (
              <ToggleButton
                id="smart"
                className="gap-1.5 px-2 text-xs"
                data-guide="labelmap-mode-smart"
              >
                {intl.formatMessage(smartSegmentMessages.tool)}
                <Kbd aria-hidden>{SMART_SEGMENT_KEY.toUpperCase()}</Kbd>
              </ToggleButton>
            )}
          </ToggleButtonGroup>
          {!smartOn && filling && (
            <p className="text-xs text-fg-muted" data-guide="labelmap-fill-help">
              {intl.formatMessage(messages.fillHelp)}
            </p>
          )}
          {!smartOn && !filling && (
            <Slider
              label={intl.formatMessage(messages.size)}
              unit={millimetres ? "mm" : "px"}
              minValue={BRUSH_SIZES.min}
              maxValue={BRUSH_SIZES.max}
              step={1}
              value={brush.size}
              onChange={(value) => labelmaps.setBrush({ size: value })}
              description="[ ]"
              data-guide="labelmap-size"
            />
          )}
          {!millimetres && !smartOn && !filling && (
            <p className="text-xs text-fg-muted" data-guide="labelmap-size-pixels">
              {intl.formatMessage(messages.sizePixels)}
            </p>
          )}
          {!smartOn && (brush.mode === "threshold" || brush.mode === "grow") && (
            <div className="grid grid-cols-2 gap-2" data-guide="labelmap-range">
              <NumberField
                label={intl.formatMessage(messages.from)}
                value={range.lower ?? Number.NaN}
                onChange={(value) =>
                  labelmaps.setBrush({ range: { ...range, lower: fromNumber(value) } })
                }
                data-guide="labelmap-from"
              />
              <NumberField
                label={intl.formatMessage(messages.to)}
                value={range.upper ?? Number.NaN}
                onChange={(value) =>
                  labelmaps.setBrush({ range: { ...range, upper: fromNumber(value) } })
                }
                data-guide="labelmap-to"
              />
              <p className="col-span-2 text-xs text-fg-muted">
                {intl.formatMessage(
                  brush.mode === "grow" ? messages.growHelp : messages.thresholdHelp,
                )}
              </p>
            </div>
          )}
          {!smartOn && brush.mode === "grow" && onSeries && (
            <div className="flex flex-col gap-1" data-guide="labelmap-grow3d">
              <Checkbox
                isSelected={brush.grow3d}
                onChange={(grow3d) => labelmaps.setBrush({ grow3d })}
              >
                {intl.formatMessage(messages.grow3d)}
              </Checkbox>
              <p className="text-xs text-fg-muted">{intl.formatMessage(messages.growSlice)}</p>
            </div>
          )}
          {onSeries && (
            <div data-guide="labelmap-follow">
              <Checkbox
                isSelected={brush.follow}
                onChange={(follow) => labelmaps.setBrush({ follow })}
              >
                {intl.formatMessage(messages.follow)}
              </Checkbox>
            </div>
          )}
          {framed && previous && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                isDisabled={!armed || smartOn !== null || brush.mode === "eraser" || copying}
                onPress={() => {
                  const label = intl.formatMessage(interpolatedFrames, {
                    label: armedName,
                    frame: previous.frame + 1,
                  });
                  setCopying(true);
                  void labelmaps
                    .interpolateFrames(slotKey, previous.key, label)
                    .then((result) =>
                      setNote(
                        intl.formatMessage(
                          result === "painted"
                            ? messages.framesInterpolated
                            : messages.nothingToInterpolateFrames,
                        ),
                      ),
                    )
                    .finally(() => setCopying(false));
                }}
                data-guide="labelmap-interpolate-frames"
              >
                {intl.formatMessage(interpolateFrames, { frame: previous.frame + 1 })}
              </Button>
            </div>
          )}
          {onSeries && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                isDisabled={!armed || smartOn !== null || brush.mode === "eraser"}
                onPress={() =>
                  setNote(
                    intl.formatMessage(
                      labelmaps.interpolate()
                        ? messages.interpolated
                        : messages.nothingToInterpolate,
                    ),
                  )
                }
                data-guide="labelmap-interpolate"
              >
                {intl.formatMessage(messages.interpolate)}
                <Kbd aria-hidden>I</Kbd>
              </Button>
            </div>
          )}
          {note && (
            <p role="status" className="text-xs text-fg-muted" data-guide="labelmap-note">
              {note}
            </p>
          )}
        </div>
      )}
      {state?.value === undefined && !working && (
        <span className="text-xs text-fg-muted">{intl.formatMessage(messages.none)}</span>
      )}
      {state?.value != null && segmentList(state.value as object, "labelmap-mask-segments")}
      {loadError && (
        <p role="alert" className="text-xs text-error-fg">
          {loadError === "offline"
            ? intl.formatMessage(unreadableOffline)
            : intl.formatMessage(unreadable, { code: loadError })}
        </p>
      )}
      {on && (hasMask || anyShown) && (
        <div className="flex flex-wrap items-end gap-2" data-guide="labelmap-display">
          {hasMask && (
            <ToggleButton
              isSelected={labelmaps.visible(slotKey)}
              onChange={(visible) => {
                // A video's: every frame's mask.
                for (const key of framed ? frames.map((item) => item.key) : []) {
                  labelmaps.setVisible(key, visible);
                }
                labelmaps.setVisible(slotKey, visible);
              }}
              className="px-2 text-xs"
              data-guide="labelmap-visible"
            >
              {intl.formatMessage(messages.showMine)}
            </ToggleButton>
          )}
          <Slider
            label={intl.formatMessage(messages.opacity)}
            unit="%"
            minValue={0}
            maxValue={100}
            step={5}
            value={Math.round(labelmaps.opacity * 100)}
            onChange={(value) => labelmaps.setOpacity(value / 100)}
            className="w-36"
            data-guide="labelmap-opacity"
          />
        </div>
      )}
      {state?.conflict && (
        <div
          className="flex flex-col gap-1 rounded-control border border-warn/40 bg-warn/10 p-2"
          data-guide="annotation-conflict"
        >
          <p className="text-xs">{intl.formatMessage(messages[state.conflict.reason])}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              onPress={() => session.resolve(slotKey, "mine")}
              data-guide="keep-mine"
            >
              {intl.formatMessage(messages.keepMine)}
            </Button>
            <Button
              onPress={() => {
                // The strokes go too, with their device draft.
                store.discard(slotKey);
                session.resolve(slotKey, "theirs");
              }}
              data-guide="use-saved"
            >
              {intl.formatMessage(messages.useSaved)}
            </Button>
          </div>
        </div>
      )}
      {renderProposals({
        actions: (proposal) => {
          const actor = proposal.row.provenance.actor;
          const name =
            actor.kind === "processor" ? proposer(proposal) : intl.formatMessage(messages.reader);
          // A propagation: its masks start the reader's on every frame they have none of, at
          // once, when that is more than the frame on screen.
          const others = canPaint && jobFrames ? jobFrames(proposal) : [];
          return (
            <>
              <ToggleButton
                isSelected={labelmaps.shown.has(proposal.row.id)}
                onChange={() => labelmaps.toggle(proposal.row.id)}
                isDisabled={!on || proposal.body === undefined}
                aria-label={intl.formatMessage(showProposal, { name })}
                className="px-2 text-xs"
                data-guide="labelmap-proposal-show"
              >
                {intl.formatMessage(messages.show)}
              </ToggleButton>
              {writable && state?.value === undefined && !working?.dirty && (
                <Button
                  onPress={() => {
                    setStartError(null);
                    labelmaps
                      .start(slotKey, proposal)
                      .catch((error: unknown) => setStartError(errorMessage(intl, error)));
                  }}
                  isDisabled={proposal.body === undefined}
                  data-guide="labelmap-proposal-edit"
                >
                  {intl.formatMessage(messages.edit)}
                </Button>
              )}
              {others.some((item) => item.key !== slotKey) && (
                <Button
                  onPress={() => void startFrames(others)}
                  isDisabled={startingFrames}
                  data-guide="labelmap-proposal-frames"
                >
                  {intl.formatMessage(startFramesMessage, { count: others.length })}
                </Button>
              )}
            </>
          );
        },
        details: (proposal) => (
          <>
            {labelmaps.shown.has(proposal.row.id) &&
              proposal.body !== undefined &&
              segmentList(proposal.body, "labelmap-proposal-segments")}
            {labelmaps.unreadable(proposal.row.id) && (
              <p
                role="alert"
                className="text-xs text-error-fg"
                data-guide="labelmap-proposal-unreadable"
              >
                {intl.formatMessage(unreadable, {
                  code: labelmaps.unreadable(proposal.row.id) ?? "",
                })}
              </p>
            )}
          </>
        ),
      })}
      {startError && (
        <p role="alert" className="text-xs text-error-fg">
          {startError}
        </p>
      )}
    </div>
  );
}
