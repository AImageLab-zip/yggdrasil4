/**
 * How a reader arms a label of a labelmap or shape task (spec §12). Up to `BUTTON_LABELS` labels
 * are buttons, the number keys picking them. More would be a wall of buttons, so they are one
 * picker, which shows the armed label: a list, and above `MANY_LABELS` (an anatomy of 77
 * structures) a box that finds one by typing; above the picker, the current label is a card of
 * its own. The number keys pick the first ten labels of a list; of a longer one, the labels used
 * last on this page. The label used last stays the task's current one from item to item.
 */
import { ComboBox, Kbd, Select, SelectItem, ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { defineMessages, useIntl } from "react-intl";
import { giveKeysBack } from "./focus.ts";

const messages = defineMessages({
  find: { id: "labels.find", defaultMessage: "Find a label" },
  findPlaceholder: { id: "labels.findPlaceholder", defaultMessage: "Type a name" },
  none: { id: "labels.none", defaultMessage: "No label matches." },
  pick: { id: "labels.pick", defaultMessage: "Pick a label" },
});

/** Above this many labels, they are a picker rather than buttons. */
export const BUTTON_LABELS = 5;
/** Above this many labels, the picker finds them by typing and the number keys pick recent ones. */
export const MANY_LABELS = 12;
/** How many recent labels stay as buttons. */
const RECENT = 6;

export interface ChooserLabel {
  readonly id: string;
  readonly color: string;
}

// The labels armed last, per task, for this page: the buttons the number keys pick.
const recentByTask = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The label of `taskId` armed last on this page, if any: the one a tool's key arms. */
export function lastLabel(taskId: string): string | undefined {
  return recentByTask.get(taskId)?.[0];
}

/** Records that `labelId` of `taskId` was armed: it becomes the first recent label. */
export function rememberLabel(taskId: string, labelId: string) {
  const before = recentByTask.get(taskId) ?? [];
  if (before[0] === labelId) return;
  recentByTask.set(taskId, [labelId, ...before.filter((id) => id !== labelId)].slice(0, RECENT));
  for (const listener of listeners) listener();
}

/**
 * The labels the buttons and the number keys reach, in order: every label of a short list; of a
 * long one, the recent labels, then the task's first labels up to `RECENT`.
 */
export function quickLabels<L extends ChooserLabel>(taskId: string, labels: readonly L[]): L[] {
  if (labels.length <= MANY_LABELS) return [...labels];
  const recent = (recentByTask.get(taskId) ?? []).flatMap((id) => {
    const label = labels.find((candidate) => candidate.id === id);
    return label ? [label] : [];
  });
  const rest = labels.filter((label) => !recent.includes(label));
  return [...recent, ...rest].slice(0, RECENT);
}

function useQuickLabels<L extends ChooserLabel>(taskId: string, labels: readonly L[]): L[] {
  useSyncExternalStore(subscribe, () => recentByTask.get(taskId));
  return quickLabels(taskId, labels);
}

/** Number keys reach ten labels: 1–9, then 0. */
const digit = (index: number) => (index < 9 ? String(index + 1) : index === 9 ? "0" : undefined);

function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}

export interface LabelChooserProps<L extends ChooserLabel> {
  taskId: string;
  /** The group's label: the task's name. */
  label: string;
  labels: readonly L[];
  name: (label: L) => string;
  armed: string | null;
  /** Arms a label, or puts the tool down (null). */
  onArm: (labelId: string | null) => void;
  isDisabled: boolean;
  isRequired: boolean;
  description?: string;
  errorMessage?: string;
  /** Shows the number keys. */
  active: boolean;
  /** `labelmap` or `shape`: the guide anchors' prefix. */
  guide: string;
}

export function LabelChooser<L extends ChooserLabel>({
  taskId,
  label,
  labels,
  name,
  armed,
  onArm,
  isDisabled,
  isRequired,
  description,
  errorMessage,
  active,
  guide,
}: LabelChooserProps<L>) {
  const intl = useIntl();
  const quick = useQuickLabels(taskId, labels);
  const [query, setQuery] = useState("");
  // A label armed elsewhere (a number key, smart segment) joins the recent ones too.
  useEffect(() => {
    if (armed !== null) rememberLabel(taskId, armed);
  }, [taskId, armed]);
  const arm = (id: string | null) => {
    if (id !== null) rememberLabel(taskId, id);
    onArm(id);
  };
  const found = query.trim()
    ? labels.filter((candidate) =>
        name(candidate).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      )
    : labels;
  /** A label in the picker's list: its colour, its name and, while keys pick it, its digit. */
  const option = (item: L) => {
    const index = quick.indexOf(item);
    const key = active && index >= 0 ? digit(index) : undefined;
    return (
      <SelectItem id={item.id} textValue={name(item)} data-guide={`${guide}-label-${item.id}`}>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <Swatch color={item.color} />
          <span className="truncate">{name(item)}</span>
          {key && (
            <Kbd aria-hidden className="ms-auto">
              {key}
            </Kbd>
          )}
        </span>
      </SelectItem>
    );
  };
  // Give the workspace its keys back once a label is picked: the number keys, the brush's, Esc.
  const blur = giveKeysBack;
  // With no tool armed, the label used last: the one a tool's key arms.
  const shownId = armed ?? lastLabel(taskId) ?? null;
  const shownLabel = labels.find((item) => item.id === shownId);
  const shownIndex = shownLabel ? quick.indexOf(shownLabel) : -1;
  // A picker's current label, large: what a stroke paints.
  const card = (
    <div
      className="flex min-h-10 items-center gap-2.5 rounded-control border border-line px-2.5 py-1.5 data-[armed]:border-ash-600"
      data-armed={armed !== null || undefined}
      data-guide={`${guide}-current`}
    >
      {shownLabel ? (
        <>
          <span
            aria-hidden
            className="size-5 shrink-0 rounded-full border border-line-strong"
            style={{ backgroundColor: shownLabel.color }}
          />
          <span className="min-w-0 flex-1 truncate text-base font-semibold">
            {name(shownLabel)}
          </span>
          {active && shownIndex >= 0 && digit(shownIndex) && (
            <Kbd aria-hidden>{digit(shownIndex)}</Kbd>
          )}
        </>
      ) : (
        <span className="text-sm text-fg-muted">{intl.formatMessage(messages.pick)}</span>
      )}
    </div>
  );
  if (labels.length > MANY_LABELS) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {card}
        <ComboBox
          className="min-w-0 flex-1"
          label={label}
          // A click lists the labels: typing narrows them.
          menuTrigger="focus"
          placeholder={intl.formatMessage(messages.findPlaceholder)}
          description={description}
          errorMessage={errorMessage}
          isRequired={isRequired}
          emptyText={intl.formatMessage(messages.none)}
          items={found}
          inputValue={query}
          onInputChange={setQuery}
          selectedKey={null}
          onSelectionChange={(id) => {
            if (id === null) return;
            arm(String(id));
            setQuery("");
            blur();
          }}
          isDisabled={isDisabled}
          data-guide={`${guide}-label-find`}
        >
          {(item: L) => option(item)}
        </ComboBox>
      </div>
    );
  }
  if (labels.length > BUTTON_LABELS) {
    return (
      <Select
        className="min-w-0 flex-1"
        label={label}
        description={description}
        errorMessage={errorMessage}
        isRequired={isRequired}
        selectedKey={shownId}
        placeholder={intl.formatMessage(messages.pick)}
        onSelectionChange={(id) => {
          if (id === null) return;
          arm(String(id));
          blur();
        }}
        isDisabled={isDisabled}
        items={labels}
        data-guide={`${guide}-labels`}
      >
        {(item: L) => option(item)}
      </Select>
    );
  }
  return (
    <ToggleButtonGroup
      className="min-w-0 flex-1"
      label={label}
      isRequired={isRequired}
      description={description}
      errorMessage={errorMessage}
      selectionMode="single"
      selectedKeys={armed ? [armed] : []}
      isDisabled={isDisabled}
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        arm(key === undefined ? null : String(key));
      }}
      data-guide={`${guide}-labels`}
    >
      {quick.map((item, index) => (
        <ToggleButton
          key={item.id}
          id={item.id}
          className="gap-1.5 px-2 text-xs"
          data-guide={`${guide}-label-${item.id}`}
        >
          <Swatch color={item.color} />
          {name(item)}
          {active && digit(index) && (
            <Kbd aria-hidden className="ms-1">
              {digit(index)}
            </Kbd>
          )}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
