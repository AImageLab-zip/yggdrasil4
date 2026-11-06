/**
 * A geometry task in the task panel (spec §6, §12): its labels arm the drawing tool (digits pick
 * them, its tool key arms the task), and the reader's shapes on the section's target are listed
 * to select, relabel, cut a hole in (polygons) or delete them. The shapes
 * themselves are drawn in the viewer; "Place in the view" draws the armed one without a pointer.
 * The list is compact, one row per shape like the labels painted of a mask: a click selects the
 * shape and moves the viewer to its slice, image or frame; its pending mark says a region-level
 * task still needs an answer, and the selected row holds its edits and region tasks. On a volume
 * the list follows the slice shown ("This slice | All", `SliceScope.tsx`). In annotation mode
 * (`compact`) the panel also counts the shapes and clears them all at its foot.
 */
import { type ShapeKind, shapeKind, useAnnotationServices } from "@yggdrasil/plugin-api";
import type { Name, Target, Task } from "@yggdrasil/specs";
import {
  Badge,
  Button,
  ComboBox,
  IconButton,
  Kbd,
  Select,
  SelectItem,
  ToggleButton,
} from "@yggdrasil/ui";
import { framedSelector, measurementText } from "@yggdrasil/viewer-shell";
import { CircleAlert, Copy, Crosshair, EyeOff, Scissors, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import { ClearButton } from "./ClearButton.tsx";
import { LabelChooser } from "./LabelChooser.tsx";
import { LabelColoursButton } from "./LabelColourPicker.tsx";
import { NothingOnSlice, SliceScope, useSliceScope } from "./SliceScope.tsx";
import type { SlotState } from "./session.ts";
import { editable } from "./session.ts";
import {
  labelOf,
  measurementsOf,
  outOfView,
  type ShapeTask,
  selectorOf,
  trackOf,
  type WorkspaceShapes,
} from "./shapes.ts";

const messages = defineMessages({
  missing: { id: "shapes.missing", defaultMessage: "Draw at least one shape." },
  none: { id: "shapes.none", defaultMessage: "No shapes yet." },
  changed: {
    id: "shapes.conflict.changed",
    defaultMessage: "This shape was changed in another tab or on another device.",
  },
  deleted: {
    id: "shapes.conflict.deleted",
    defaultMessage: "This shape was deleted in another tab or on another device.",
  },
  keepMine: { id: "shapes.keepMine", defaultMessage: "Keep mine" },
  useSaved: { id: "shapes.useSaved", defaultMessage: "Use the saved one" },
  pending: { id: "shapes.pending", defaultMessage: "Tasks to answer" },
  outOfView: { id: "shapes.outOfView", defaultMessage: "Out of view from here" },
  outside: { id: "shapes.outside", defaultMessage: "Out of view" },
  place: { id: "shapes.place", defaultMessage: "Place in the view" },
  label: { id: "shapes.label", defaultMessage: "Label" },
  hole: { id: "shapes.hole", defaultMessage: "Cut a hole" },
  clearTask: { id: "shapes.clearTask", defaultMessage: "Delete every shape" },
  clearTaskText: {
    id: "shapes.clearTaskText",
    defaultMessage: "Every shape of this task on this item is deleted.",
  },
});
const clearTaskTitle = defineMessage<{ task: string }>({
  id: "shapes.clearTaskTitle",
  defaultMessage: "Delete every shape of {task}?",
});
const pendingCount = defineMessage<{ count: number }>({
  id: "shapes.pendingCount",
  defaultMessage: "{count, plural, one {# to answer} other {# to answer}}",
});
const holeHint = defineMessage<{ name: string }>({
  id: "shapes.holeHint",
  defaultMessage: "Draw the hole inside {name} as a polygon. Esc puts the tool down.",
});
const shapeName = defineMessage<{ label: string; n: number }>({
  id: "shapes.item",
  defaultMessage: "{label} {n}",
});
const copyFrame = defineMessage<{ count: number; frame: number }>({
  id: "shapes.copyFrame",
  defaultMessage:
    "Copy {count, plural, one {the shape} other {the # shapes}} of frame {frame} here",
});
const shapeCount = defineMessage<{ count: number }>({
  id: "shapes.count",
  defaultMessage: "{count, plural, one {# shape} other {# shapes}}",
});
const deleteShape = defineMessage<{ name: string }>({
  id: "shapes.deleteItem",
  defaultMessage: "Delete {name}",
});

/** The names the list gives a task's shapes ("Lesion 2"), by slot key. */
export function shapeNames(
  intl: IntlShape,
  entry: ShapeTask,
  states: readonly (readonly [string, SlotState])[],
  text: (name: Name) => string,
): Map<string, string> {
  const labels = new Map(entry.labels.map((label) => [label.id, label]));
  return new Map(
    states.map(([key, state], n) => {
      const label = labels.get(labelOf(entry, state.value) ?? "");
      return [
        key,
        intl.formatMessage(shapeName, { label: label ? text(label.name) : "?", n: n + 1 }),
      ];
    }),
  );
}

export interface ShapeTaskFieldProps {
  /** For the label colours chosen on this device. */
  projectId: string;
  task: Task;
  /** The section's target: on a series, the list can follow the slice shown. */
  target: Target;
  entry: ShapeTask;
  /** The reader's shapes of the task on the section's target, by slot key. */
  states: readonly (readonly [string, SlotState])[];
  shapes: WorkspaceShapes;
  canWrite: boolean;
  required: boolean;
  /** Says why the task is not answered (no shapes), once the reader tried to submit. */
  missing: boolean;
  /** The key that arms the task's tool. */
  toolKey?: string;
  /** Digits pick this task's labels. */
  active: boolean;
  text: (name: Name) => string;
  /** The selected shape's region-level tasks, shown under it. */
  region?: ReactNode;
  /** Annotation mode's switcher shows the task alone and names it: the field is leaner. */
  compact?: boolean;
}

export function ShapeTaskField({
  projectId,
  task,
  target,
  entry,
  states,
  shapes,
  canWrite,
  required,
  missing,
  toolKey,
  active,
  text,
  region,
  compact = false,
}: ShapeTaskFieldProps) {
  const intl = useIntl();
  const tool = shapes.tool?.taskId === task.id ? shapes.tool : null;
  const armed = tool && tool.hole === undefined ? tool.labelId : null;
  const selected = shapes.layer.selected;
  const labels = new Map(entry.labels.map((label) => [label.id, label]));
  const names = shapeNames(intl, entry, states, text);
  const kind = shapeKind(entry.type.shape);
  const { media } = useAnnotationServices();
  // On a volume (or a stack of images), the list shows the shapes on the slice of the current
  // view, the selected one and any in conflict; All lists every shape.
  const { offered, scope, setScope, slice } = useSliceScope(target, shapes.layer.slices);
  const onSlice = slice ? new Set(slice.shapes) : null;
  const listed = onSlice
    ? states.filter(([key, state]) => onSlice.has(key) || key === selected || state.conflict)
    : states;
  /** Selects shape `key` and brings it on screen: its slice, image or video frame. */
  const focus = (key: string) => {
    shapes.focus(key);
    const state = states.find(([candidate]) => candidate === key)?.[1];
    const framed = state && framedSelector(selectorOf(state.value));
    if (framed && media?.position()) media.seek(framed.frame);
  };
  const pendingKeys = canWrite
    ? states.map(([key]) => key).filter((key) => shapes.pending.has(key))
    : [];
  // On a video: the reader's shapes of the nearest earlier frame whose tracks have no keyframe
  // on the frame shown or after it and are not held here (those show interpolated or held), to
  // copy here.
  const frame = canWrite ? shapes.frameOf(task.id) : undefined;
  const copyable = (() => {
    if (typeof frame !== "number") return null;
    const onFrames = states.flatMap(([key, state]) => {
      const selector = framedSelector(selectorOf(state.value));
      return selector
        ? [
            {
              key,
              frame: selector.frame,
              track: trackOf(state.value, state.id),
              outside: outOfView(state.value),
            },
          ]
        : [];
    });
    const here = new Set([
      ...onFrames.filter((item) => item.frame >= frame).map(({ track }) => track),
      ...[...shapes.interpolated.values()]
        .filter(({ taskId }) => taskId === task.id)
        .map(({ track }) => track),
    ]);
    const before = onFrames.filter(
      (item) => item.frame < frame && !item.outside && !here.has(item.track),
    );
    const from = Math.max(-1, ...before.map((item) => item.frame));
    const keys = before.filter((item) => item.frame === from).map(({ key }) => key);
    return keys.length > 0 ? { from, keys } : null;
  })();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-1">
        <LabelChooser
          taskId={task.id}
          // With the switcher, it names the task already.
          label={compact ? intl.formatMessage(messages.label) : text(task.name)}
          labels={entry.labels}
          name={(label) => text(label.name)}
          armed={armed}
          onArm={(id) => (id === null ? shapes.disarm() : shapes.arm(task.id, id))}
          isDisabled={!canWrite}
          isRequired={required}
          errorMessage={missing ? intl.formatMessage(messages.missing) : undefined}
          active={active}
          guide="shape"
        />
        <LabelColoursButton
          projectId={projectId}
          taskId={task.id}
          labels={entry.labels}
          text={text}
        />
      </div>
      {toolKey && canWrite && !compact && (
        <p className="text-xs text-fg-muted">
          <Kbd aria-hidden>{toolKey.toUpperCase()}</Kbd> {entry.type.name}
        </p>
      )}
      {tool?.hole !== undefined && (
        <p className="text-xs text-fg-muted" data-guide="shape-hole-hint">
          {intl.formatMessage(holeHint, { name: names.get(tool.hole) ?? "" })}
        </p>
      )}
      {tool && canWrite && (
        <Button className="self-start" onPress={() => shapes.place()} data-guide="shape-place">
          <Crosshair aria-hidden />
          {intl.formatMessage(messages.place)}
        </Button>
      )}
      {copyable && typeof frame === "number" && (
        <Button
          className="self-start text-xs"
          onPress={() => shapes.copyToFrame(copyable.keys, frame)}
          data-guide="shape-copy-frame"
        >
          <Copy aria-hidden />
          {intl.formatMessage(copyFrame, {
            count: copyable.keys.length,
            frame: copyable.from + 1,
          })}
        </Button>
      )}
      {canWrite && selected !== null && shapes.interpolated.get(selected)?.taskId === task.id && (
        <div className="flex flex-col items-start gap-1" data-guide="shape-tween">
          <Button
            className="text-xs"
            onPress={() => shapes.outOfView(selected)}
            data-guide="shape-out-of-view"
          >
            <EyeOff aria-hidden />
            {intl.formatMessage(messages.outOfView)}
          </Button>
        </div>
      )}
      {(compact || offered) && states.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-guide="shape-count">
          {compact && <span>{intl.formatMessage(shapeCount, { count: states.length })}</span>}
          {compact && pendingKeys.length > 0 && (
            <Button
              variant="ghost"
              className="px-2 text-xs"
              onPress={() => focus(pendingKeys[0] ?? "")}
              data-guide="shape-pending-next"
            >
              <Badge tone="warn">
                {intl.formatMessage(pendingCount, { count: pendingKeys.length })}
              </Badge>
            </Button>
          )}
          {offered && <SliceScope scope={scope} onChange={setScope} />}
        </div>
      )}
      {states.length === 0 ? (
        !compact && <p className="text-xs text-fg-muted">{intl.formatMessage(messages.none)}</p>
      ) : listed.length === 0 ? (
        <NothingOnSlice />
      ) : (
        <ul className="flex flex-col" data-guide="shape-list">
          {listed.map(([key, state]) => {
            const label = labels.get(labelOf(entry, state.value) ?? "");
            const name = names.get(key) ?? "";
            const isSelected = selected === key;
            const pending = canWrite && shapes.pending.has(key);
            // Lengths and angles, not a region's area and statistics (the viewer's to show).
            const measured = MEASURING.has(kind)
              ? measurementText(intl, kind, measurementsOf(entry, state.value))
              : "";
            return (
              <li
                key={key}
                className="flex flex-col rounded-control data-[selected]:bg-subtle"
                data-guide="shape-item"
                data-annotation={state.id}
                data-selected={isSelected || undefined}
                data-pending={pending || undefined}
              >
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="flex h-control min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-start text-sm outline-none hover:bg-subtle focus-visible:focus-ring"
                    aria-pressed={isSelected}
                    onClick={() => (isSelected ? shapes.select(null) : focus(key))}
                    data-guide="shape-select"
                  >
                    <span
                      aria-hidden
                      className="inline-block size-3 shrink-0 rounded-full"
                      style={{ backgroundColor: label?.color }}
                    />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {measured && (
                      <span
                        className="shrink-0 font-mono text-xs text-fg-muted"
                        data-guide="shape-measurement"
                      >
                        {measured}
                      </span>
                    )}
                    {outOfView(state.value) && (
                      <EyeOff
                        role="img"
                        aria-label={intl.formatMessage(messages.outside)}
                        className="size-3.5 shrink-0 text-fg-muted"
                        data-guide="shape-outside"
                      />
                    )}
                    {pending && (
                      <CircleAlert
                        role="img"
                        aria-label={intl.formatMessage(messages.pending)}
                        className="size-3.5 shrink-0 text-warn-fg"
                        data-guide="shape-pending"
                      />
                    )}
                  </button>
                  {canWrite && (
                    <IconButton
                      icon={Trash2}
                      label={intl.formatMessage(deleteShape, { name })}
                      onPress={() => shapes.remove(key)}
                      isDisabled={!editable(state)}
                      data-guide="shape-delete"
                    />
                  )}
                </div>
                {isSelected && canWrite && editable(state) && (
                  <div className="flex flex-col gap-2 px-2 pb-2" data-guide="shape-edit">
                    <div className="flex flex-wrap items-end gap-2">
                      {entry.labels.length > 1 && (
                        <LabelPicker
                          label={intl.formatMessage(messages.label)}
                          count={entry.labels.length}
                          selectedKey={labelOf(entry, state.value) ?? null}
                          onSelect={(id) => shapes.relabel(key, id)}
                        >
                          {entry.labels.map((option) => (
                            <SelectItem
                              key={option.id}
                              id={option.id}
                              textValue={text(option.name)}
                            >
                              <span className="flex items-center gap-2">
                                <span
                                  aria-hidden
                                  className="inline-block size-2.5 rounded-full"
                                  style={{ backgroundColor: option.color }}
                                />
                                {text(option.name)}
                              </span>
                            </SelectItem>
                          ))}
                        </LabelPicker>
                      )}
                      {entry.type.shape.geometry === "Polygon" && (
                        <ToggleButton
                          className="gap-1.5 px-2 text-xs"
                          isSelected={shapes.tool?.hole === key}
                          onChange={() => shapes.cutHole(key)}
                          data-guide="shape-hole"
                        >
                          <Scissors aria-hidden className="size-3.5" />
                          {intl.formatMessage(messages.hole)}
                        </ToggleButton>
                      )}
                    </div>
                  </div>
                )}
                {state.conflict && (
                  <div
                    className="mx-2 mb-1 flex flex-col gap-1 rounded-control border border-warn/40 bg-warn/10 p-2"
                    data-guide="annotation-conflict"
                  >
                    <p className="text-xs">{intl.formatMessage(messages[state.conflict.reason])}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        onPress={() => shapes.resolve(key, "mine")}
                        data-guide="keep-mine"
                      >
                        {intl.formatMessage(messages.keepMine)}
                      </Button>
                      <Button onPress={() => shapes.resolve(key, "theirs")} data-guide="use-saved">
                        {intl.formatMessage(messages.useSaved)}
                      </Button>
                    </div>
                  </div>
                )}
                {isSelected && region && <div className="px-2 pb-2">{region}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {compact && canWrite && states.some(([, state]) => editable(state)) && (
        <ClearButton
          text
          title={intl.formatMessage(clearTaskTitle, { task: text(task.name) })}
          label={intl.formatMessage(messages.clearTask)}
          description={intl.formatMessage(messages.clearTaskText)}
          onClear={() => {
            for (const [key] of states) shapes.remove(key);
          }}
          data-guide="shape-clear"
        />
      )}
    </div>
  );
}

/** Kinds whose measurements the list shows: the measuring tools', never a region's statistics. */
const MEASURING: ReadonlySet<ShapeKind> = new Set([
  "line",
  "polyline",
  "angle",
  "cobb",
  "bidirectional",
  "probe",
]);

/** Above this many labels the picker filters as one types (a long anatomy list); below it, a
 * select keeps the workspace's keys working once a label is picked (no text box keeps focus). */
const FILTERED_LABELS = 8;

function LabelPicker({
  label,
  count,
  selectedKey,
  onSelect,
  children,
}: {
  label: string;
  count: number;
  selectedKey: string | null;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  const props = { label, className: "min-w-32 flex-1", "data-guide": "shape-relabel" } as const;
  return count > FILTERED_LABELS ? (
    <ComboBox
      {...props}
      selectedKey={selectedKey}
      onSelectionChange={(id) => id !== null && onSelect(String(id))}
    >
      {children}
    </ComboBox>
  ) : (
    <Select {...props} value={selectedKey} onChange={(id) => id !== null && onSelect(String(id))}>
      {children}
    </Select>
  );
}
