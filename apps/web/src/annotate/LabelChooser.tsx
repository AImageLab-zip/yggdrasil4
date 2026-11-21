/**
 * How a reader arms a label of a labelmap or shape task (spec §12). Up to `BUTTON_LABELS` labels
 * are buttons, the number keys picking them. More would be a wall of buttons, so they are one
 * picker, which shows the armed label: a list, and above `MANY_LABELS` (an anatomy of 77
 * structures) a box that finds one by typing; above the picker, the current label is a card of
 * its own. The number keys pick the first ten labels of a list; of a longer one, the labels used
 * last on this page. The label used last stays the task's current one from item to item.
 */
import {
  ComboBox,
  cn,
  Kbd,
  Select,
  SelectItem,
  ToggleButton,
  ToggleButtonGroup,
} from "@yggdrasil/ui";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import {
  ToggleButton as RACToggleButton,
  ToggleButtonGroup as RACToggleButtonGroup,
} from "react-aria-components";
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
          <span className="wrap-break-word">{name(item)}</span>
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
          <span className="min-w-0 flex-1 wrap-break-word text-base font-semibold">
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
  // Read only (outside annotation mode): the labels as a list of one-line rows, never wrapping.
  if (isDisabled && !active && labels.length <= MANY_LABELS) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="wrap-break-word text-xs font-medium">{label}</span>
        <LabelList
          taskId={taskId}
          label={label}
          labels={labels}
          name={name}
          armed={armed}
          onArm={onArm}
          isDisabled
          errorMessage={errorMessage}
          active={false}
          guide={guide}
          className="-ms-3"
        />
      </div>
    );
  }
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

export interface LabelListProps<L extends ChooserLabel> {
  taskId: string;
  /** Names the list for assistive technology (the panel's section heading shows "Labels"). */
  label: string;
  labels: readonly L[];
  name: (label: L) => string;
  armed: string | null;
  /** Arms a label, or puts the tool down (null). */
  onArm: (labelId: string | null) => void;
  isDisabled: boolean;
  /** Shown under the list, once the reader tried to submit. */
  errorMessage?: string | undefined;
  /** Shows the number keys. */
  active: boolean;
  /** `labelmap` or `shape`: the guide anchors' prefix. */
  guide: string;
  /** What each label measures on the item (a volume, a count), right aligned. */
  size?: (label: L) => string | undefined;
  /** Each row's own buttons at its end (show or hide, clear), outside the list's choice. */
  actions?: (label: L) => ReactNode;
  /** How many icon buttons `actions` holds per row, so the rows keep room for them. */
  actionCount?: number;
  className?: string;
}

/**
 * The labels of a task as one list, one row each (annotation mode's task panel): its number key,
 * colour, name and what is painted or drawn of it, with its own buttons at the end. A row arms its
 * label; the armed one is marked. Up to `MANY_LABELS` labels are all listed; a longer list finds a
 * label by typing above its recent ones.
 */
export function LabelList<L extends ChooserLabel>({
  taskId,
  label,
  labels,
  name,
  armed,
  onArm,
  isDisabled,
  errorMessage,
  active,
  guide,
  size,
  actions,
  actionCount = 0,
  className,
}: LabelListProps<L>) {
  const intl = useIntl();
  const quick = useQuickLabels(taskId, labels);
  const [query, setQuery] = useState("");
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
  // Each row keeps room at its end for its buttons (26 px each).
  const room = { paddingInlineEnd: `${actionCount > 0 ? actionCount * 1.625 + 0.375 : 0.75}rem` };
  return (
    <div className={cn("flex flex-col", className)}>
      {labels.length > MANY_LABELS && (
        <ComboBox
          className="mx-3 mb-1"
          label={intl.formatMessage(messages.find)}
          menuTrigger="focus"
          placeholder={intl.formatMessage(messages.findPlaceholder)}
          emptyText={intl.formatMessage(messages.none)}
          items={found}
          inputValue={query}
          onInputChange={setQuery}
          selectedKey={null}
          onSelectionChange={(id) => {
            if (id === null) return;
            arm(String(id));
            setQuery("");
            giveKeysBack();
          }}
          isDisabled={isDisabled}
          data-guide={`${guide}-label-find`}
        >
          {(item: L) => (
            <SelectItem
              id={item.id}
              textValue={name(item)}
              data-guide={`${guide}-label-${item.id}`}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <Swatch color={item.color} />
                <span className="wrap-break-word">{name(item)}</span>
              </span>
            </SelectItem>
          )}
        </ComboBox>
      )}
      <div className="relative">
        <RACToggleButtonGroup
          aria-label={label}
          aria-describedby={errorMessage ? `${taskId}-labels-error` : undefined}
          orientation="vertical"
          selectionMode="single"
          selectedKeys={armed ? [armed] : []}
          isDisabled={isDisabled}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            arm(key === undefined ? null : String(key));
          }}
          className="flex flex-col"
          data-guide={`${guide}-labels`}
        >
          {quick.map((item, index) => {
            const key = active ? digit(index) : undefined;
            const measured = size?.(item);
            return (
              <RACToggleButton
                key={item.id}
                id={item.id}
                style={room}
                className="relative flex min-h-[max(2rem,var(--ygg-control-height))] w-full cursor-default items-center gap-2.5 ps-3 text-start text-[0.8125rem] text-fg outline-none before:absolute before:inset-y-0 before:start-0 before:w-0.5 data-disabled:opacity-60 data-focus-visible:focus-ring data-hovered:bg-subtle data-selected:bg-ash-600/12 data-selected:before:bg-ash-600"
                data-guide={`${guide}-label-${item.id}`}
                data-label={item.id}
                // A label something is painted or drawn of (what it measures shows).
                data-painted={measured !== undefined || undefined}
              >
                <span aria-hidden className="flex w-4 shrink-0 justify-center">
                  {key && (
                    <Kbd className="h-4 min-w-4 px-0.5 text-[0.625rem] text-fg-muted">{key}</Kbd>
                  )}
                </span>
                <span
                  aria-hidden
                  className="size-3 shrink-0 rounded-[3px]"
                  style={{ backgroundColor: item.color }}
                />
                <span className="min-w-0 flex-1 wrap-break-word" title={name(item)}>
                  {name(item)}
                </span>
                {measured !== undefined && (
                  <span className="shrink-0 text-end font-mono text-[0.6875rem] text-fg-muted tabular-nums">
                    {measured}
                  </span>
                )}
              </RACToggleButton>
            );
          })}
        </RACToggleButtonGroup>
        {actions && (
          <div className="pointer-events-none absolute inset-y-0 end-0 flex flex-col">
            {quick.map((item) => (
              <div
                key={item.id}
                className="pointer-events-auto flex h-[max(2rem,var(--ygg-control-height))] items-center justify-end pe-1.5"
                data-label={item.id}
              >
                {actions(item)}
              </div>
            ))}
          </div>
        )}
      </div>
      {errorMessage && (
        <p
          id={`${taskId}-labels-error`}
          className="wrap-break-word px-3 pt-1 text-xs text-error-fg"
        >
          {errorMessage}
        </p>
      )}
    </div>
  );
}
