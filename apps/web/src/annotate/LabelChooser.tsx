/**
 * How a reader arms a label of a labelmap or shape task (spec §12). A few labels are buttons,
 * the number keys picking them. Many labels (an anatomy of 77 structures) would be a wall of
 * buttons, so above `MANY_LABELS` a box finds one by typing, and only the labels used last on
 * this page stay as buttons, the armed one first; the number keys pick those.
 */
import { ComboBox, Kbd, SelectItem, ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  find: { id: "labels.find", defaultMessage: "Find a label" },
  findPlaceholder: { id: "labels.findPlaceholder", defaultMessage: "Type a name" },
  none: { id: "labels.none", defaultMessage: "No label matches." },
});

/** Above this many labels, a box finds them and only the recent ones are buttons. */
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
  const many = labels.length > MANY_LABELS;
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
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <ToggleButtonGroup
        className="min-w-0"
        label={label}
        isRequired={isRequired}
        description={many ? undefined : description}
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
      {many && (
        <ComboBox
          label={intl.formatMessage(messages.find)}
          placeholder={intl.formatMessage(messages.findPlaceholder)}
          description={description}
          emptyText={intl.formatMessage(messages.none)}
          items={found}
          inputValue={query}
          onInputChange={setQuery}
          selectedKey={null}
          onSelectionChange={(id) => {
            if (id === null) return;
            arm(String(id));
            setQuery("");
            // Give the workspace its keys back: the number keys, the brush's, Escape.
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          }}
          isDisabled={isDisabled}
          data-guide={`${guide}-label-find`}
        >
          {(item: L) => (
            <SelectItem id={item.id} textValue={name(item)}>
              <span className="flex items-center gap-2">
                <Swatch color={item.color} />
                {name(item)}
              </span>
            </SelectItem>
          )}
        </ComboBox>
      )}
    </div>
  );
}
