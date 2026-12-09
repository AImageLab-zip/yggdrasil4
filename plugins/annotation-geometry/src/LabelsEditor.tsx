import type { ConfigEditorProps, TextLookup } from "@yggdrasil/plugin-api";
import type { Label } from "@yggdrasil/specs";
import { Button, Checkbox, IconButton, nextLabelColor, TextField } from "@yggdrasil/ui";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRef } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  labels: { id: "labels.labels", defaultMessage: "Labels" },
  name: { id: "labels.name", defaultMessage: "Name" },
  id: { id: "labels.id", defaultMessage: "ID" },
  color: { id: "labels.color", defaultMessage: "Colour" },
  colorInvalid: { id: "labels.colorInvalid", defaultMessage: "A colour such as #E5484D." },
  system: { id: "labels.system", defaultMessage: "Code system" },
  code: { id: "labels.code", defaultMessage: "Code" },
  display: { id: "labels.display", defaultMessage: "Code display" },
  codeHelp: {
    id: "labels.codeHelp",
    defaultMessage: "Optional ontology code (e.g. http://snomed.info/sct).",
  },
  idHelp: {
    id: "labels.idHelp",
    defaultMessage: "Letters, digits, . _ -",
  },
  idInvalid: {
    id: "labels.idInvalid",
    defaultMessage: "Start with a letter or digit; then letters, digits, . _ -",
  },
  idDuplicate: { id: "labels.idDuplicate", defaultMessage: "This ID is already used." },
  add: { id: "labels.add", defaultMessage: "Add label" },
  needed: { id: "labels.needed", defaultMessage: "Needed for done" },
  neededHelp: {
    id: "labels.neededHelp",
    defaultMessage: "Done when each needed label has a voxel.",
  },
  onShapes: { id: "labels.onShapes", defaultMessage: "Show labels on the shapes" },
  onShapesHelp: {
    id: "labels.onShapesHelp",
    defaultMessage:
      "Each shape shows its label at its centre (short IDs such as 11 as they are). Readers can turn it off for themselves.",
  },
  neededShapesHelp: {
    id: "labels.neededShapesHelp",
    defaultMessage: "Done when each needed label has a shape; none needed: done with any shape.",
  },
});

const rowMessages = {
  moveUp: defineMessage<{ name: string }>({
    id: "labels.moveUp",
    defaultMessage: "Move {name} up",
  }),
  moveDown: defineMessage<{ name: string }>({
    id: "labels.moveDown",
    defaultMessage: "Move {name} down",
  }),
  remove: defineMessage<{ name: string }>({ id: "labels.remove", defaultMessage: "Remove {name}" }),
  row: defineMessage<{ position: number }>({
    id: "labels.row",
    defaultMessage: "Label {position, number}",
  }),
};

/** `localId` and `color` in `specs/common`. */
const LOCAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** An ID made from a name: ASCII letters and digits joined by dashes, at most 48 long. */
function slugOf(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

/**
 * The ID a row takes when its name changes to `name` (as the wizard's tasks and form fields do):
 * it follows the name while the ID is automatic, that is the row was added here, or it still has
 * no name and its counter ID (`<prefix>-<n>`; a published row always has a name). Undefined when
 * the ID stays. `automatic` holds the automatic IDs of the rows added here.
 */
function idFollowingName(
  row: { readonly id: string; readonly name: unknown },
  name: string,
  prefix: string,
  used: readonly string[],
  automatic: Set<string>,
): string | undefined {
  const blank = row.name === "" && new RegExp(`^${prefix}-\\d+$`).test(row.id);
  if (!automatic.has(row.id) && !blank) return undefined;
  const base = slugOf(name);
  if (base === "") return undefined;
  const taken = new Set(used.filter((other) => other !== row.id));
  let next = base;
  for (let n = 2; taken.has(next); n++) next = `${base}-${n}`;
  if (next === row.id) return undefined;
  automatic.delete(row.id);
  automatic.add(next);
  return next;
}
const COLOR = /^#[0-9A-F]{6}$/;

export interface LabelsEditorProps {
  labels: readonly Label[];
  /** The new labels and, with `required`, the labels needed for done (`undefined`: all). */
  onChange: (labels: Label[], required: string[] | undefined) => void;
  text: TextLookup;
  /**
   * The labels a reader's mask needs for the task to be done (a labelmap's `requiredLabels`):
   * given, each row has a "Needed for done" checkbox. `ids` absent means every label.
   */
  required?:
    | {
        readonly ids: readonly string[] | undefined;
        /** What a needed label must have: a voxel of a mask (the default) or a shape. */
        readonly of?: "voxel" | "shape";
      }
    | undefined;
}

/**
 * The needed labels as a config writes them: the IDs of `labels` that `needed` keeps, in label
 * order, or `undefined` when that is every label (the default, left out of the config).
 */
function requiredLabels(
  labels: readonly Label[],
  needed: (id: string) => boolean,
): string[] | undefined {
  const ids = [...new Set(labels.map((label) => label.id))];
  const kept = ids.filter(needed);
  return kept.length === ids.length ? undefined : kept;
}

/**
 * Edits the labels of a geometry or segmentation task (spec §6, §17): name, ID, colour and an
 * optional ontology code per row, reordering, adding and removing (at least one stays). A new
 * label takes the next palette colour the others do not use; any colour may replace it. The code's
 * `display` is edited too (an empty one is left out); the guideline is kept.
 */
export function LabelsEditor({ labels, onChange: changed, text, required }: LabelsEditorProps) {
  const intl = useIntl();
  // The IDs of labels added here, which follow their names until an ID is typed.
  const automatic = useRef(new Set<string>()).current;
  const neededIds = required?.ids;
  const isNeeded = (id: string) => neededIds === undefined || neededIds.includes(id);
  /**
   * Labels changed: `needed` says which of `next` the task needs (by default, all), and the editor
   * reports them as a config writes them.
   */
  const onChange = (next: Label[], needed: (label: Label, index: number) => boolean) => {
    if (!required) return changed(next, undefined);
    const kept = new Set(next.filter(needed).map(({ id }) => id));
    changed(
      next,
      requiredLabels(next, (id) => kept.has(id)),
    );
  };
  /**
   * Whether the label at `index` was needed: a renamed or edited label keeps its choice, and a new
   * one (past the old labels) is needed.
   */
  const asBefore = (_: Label, index: number) => {
    const before = labels[index];
    return before === undefined || isNeeded(before.id);
  };
  const update = (index: number, change: Partial<Label>) =>
    onChange(
      labels.map((label, i) => (i === index ? { ...label, ...change } : label)),
      asBefore,
    );
  const rename = (index: number, name: string) => {
    const label = labels[index];
    if (!label) return;
    const id = idFollowingName(
      label,
      name,
      "label",
      labels.map((l) => l.id),
      automatic,
    );
    update(index, id ? { name, id } : { name });
  };
  const setCode = (index: number, change: { system?: string; code?: string; display?: string }) => {
    const label = labels[index];
    if (!label) return;
    const { display, ...parts } = { system: "", code: "", ...label.code, ...change };
    const next = display ? { ...parts, display } : parts;
    const { code: _, ...rest } = label;
    onChange(
      labels.map((item, i) => {
        if (i !== index) return item;
        // Both parts empty: the label has no code.
        return next.system === "" && next.code === "" && !("display" in next)
          ? rest
          : { ...rest, code: next };
      }),
      asBefore,
    );
  };
  const move = (from: number, to: number) => {
    const next = [...labels];
    const [label] = next.splice(from, 1);
    if (label) next.splice(to, 0, label);
    onChange(next, ({ id }) => isNeeded(id));
  };
  const add = () => {
    const used = new Set(labels.map((l) => l.id));
    let n = labels.length + 1;
    while (used.has(`label-${n}`)) n++;
    const color = nextLabelColor(labels.map((l) => l.color));
    automatic.add(`label-${n}`);
    onChange([...labels, { id: `label-${n}`, name: "", color }], asBefore);
  };
  const idError = (index: number, id: string) => {
    if (!LOCAL_ID.test(id)) return intl.formatMessage(messages.idInvalid);
    if (labels.findIndex((l) => l.id === id) !== index) {
      return intl.formatMessage(messages.idDuplicate);
    }
    return undefined;
  };

  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-guide="labels-editor">
      <legend className="mb-1 text-xs font-medium text-fg">
        {intl.formatMessage(messages.labels)}
      </legend>
      <ol className="flex flex-col gap-2">
        {labels.map((label, index) => {
          // Rows are keyed by position: keying by the ID would remount a row while its ID is typed.
          const name = typeof label.name === "string" ? label.name : text(label.name);
          const shown = name || intl.formatMessage(rowMessages.row, { position: index + 1 });
          const error = idError(index, label.id);
          const colorValid = COLOR.test(label.color);
          return (
            <li
              key={index}
              className="flex flex-col gap-2 rounded-panel border border-line p-2"
              data-guide="label-row"
            >
              <div className="flex flex-wrap items-start gap-2">
                <TextField
                  label={intl.formatMessage(messages.name)}
                  value={name}
                  onChange={(value) => rename(index, value)}
                  isRequired
                  validationBehavior="aria"
                  className="min-w-32 flex-[2]"
                />
                <TextField
                  label={intl.formatMessage(messages.id)}
                  value={label.id}
                  onChange={(id) => {
                    // A typed ID is the admin's own: it no longer follows the name.
                    automatic.delete(label.id);
                    update(index, { id });
                  }}
                  mono
                  isRequired
                  isInvalid={error !== undefined}
                  errorMessage={error}
                  validationBehavior="aria"
                  className="min-w-24 flex-1"
                />
                <div className="flex items-start gap-1.5">
                  <span
                    aria-hidden
                    className="mt-6 size-5 shrink-0 rounded-control border border-line-strong"
                    style={{ backgroundColor: colorValid ? label.color : "transparent" }}
                  />
                  <TextField
                    label={intl.formatMessage(messages.color)}
                    value={label.color}
                    onChange={(color) => update(index, { color: color.toUpperCase() })}
                    mono
                    isRequired
                    isInvalid={!colorValid}
                    errorMessage={
                      colorValid ? undefined : intl.formatMessage(messages.colorInvalid)
                    }
                    validationBehavior="aria"
                    maxLength={7}
                    className="w-28"
                  />
                </div>
                <div className="flex items-center self-end">
                  <IconButton
                    icon={ArrowUp}
                    label={intl.formatMessage(rowMessages.moveUp, { name: shown })}
                    isDisabled={index === 0}
                    onPress={() => move(index, index - 1)}
                  />
                  <IconButton
                    icon={ArrowDown}
                    label={intl.formatMessage(rowMessages.moveDown, { name: shown })}
                    isDisabled={index === labels.length - 1}
                    onPress={() => move(index, index + 1)}
                  />
                  <IconButton
                    icon={Trash2}
                    label={intl.formatMessage(rowMessages.remove, { name: shown })}
                    isDisabled={labels.length <= 1}
                    onPress={() =>
                      onChange(
                        labels.filter((_, i) => i !== index),
                        ({ id }) => isNeeded(id),
                      )
                    }
                  />
                </div>
              </div>
              {required && (
                <Checkbox
                  isSelected={isNeeded(label.id)}
                  onChange={(on) =>
                    onChange([...labels], (item, i) => (i === index ? on : isNeeded(item.id)))
                  }
                  data-guide="label-needed"
                >
                  {intl.formatMessage(messages.needed)}
                </Checkbox>
              )}
              <div className="flex flex-wrap items-start gap-2">
                <TextField
                  label={intl.formatMessage(messages.system)}
                  value={label.code?.system ?? ""}
                  onChange={(system) => setCode(index, { system })}
                  maxLength={256}
                  className="min-w-40 flex-[2]"
                />
                <TextField
                  label={intl.formatMessage(messages.code)}
                  value={label.code?.code ?? ""}
                  onChange={(code) => setCode(index, { code })}
                  mono
                  maxLength={128}
                  className="min-w-24 flex-1"
                />
                <TextField
                  label={intl.formatMessage(messages.display)}
                  value={label.code?.display ?? ""}
                  onChange={(display) => setCode(index, { display })}
                  maxLength={256}
                  className="min-w-32 flex-[2]"
                />
              </div>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-fg-muted">
        {intl.formatMessage(messages.idHelp)} {intl.formatMessage(messages.codeHelp)}
        {required && (
          <>
            {" "}
            {intl.formatMessage(
              required.of === "shape" ? messages.neededShapesHelp : messages.neededHelp,
            )}
          </>
        )}
      </p>
      <Button onPress={add} className="self-start">
        <Plus aria-hidden />
        {intl.formatMessage(messages.add)}
      </Button>
    </fieldset>
  );
}

/** A config with labels, as the geometry and segmentation types have. */
interface Labelled {
  readonly labels: readonly Label[];
  readonly requiredLabels?: readonly string[];
}

/**
 * The config editor of every labelled geometry type: its labels, each with whether the task needs
 * a shape of it to be done (`requiredLabels`, specs 1.67.0, written only when not every label is
 * needed; none needed: done with any shape).
 */
export function LabelsConfigEditor<Config extends Labelled>({
  value,
  onChange,
  text,
}: ConfigEditorProps<Config>) {
  return (
    <LabelsEditor
      labels={value.labels}
      required={{ ids: value.requiredLabels, of: "shape" }}
      onChange={(labels, required) => {
        const { requiredLabels: _, ...rest } = value;
        // The generated types are tuples of the schema's `minItems`; the host validates the config.
        onChange({
          ...rest,
          labels,
          ...(required !== undefined && { requiredLabels: required }),
        } as unknown as Config);
      }}
      text={text}
    />
  );
}

/** A config of a closed shape type: labelled, and whether the labels show on the shapes. */
interface ClosedLabelled extends Labelled {
  readonly labelsOnShapes?: boolean;
}

/**
 * The config editor of the closed shape types (polygon, freehand, box, ellipse, oriented box):
 * their labels, and whether every reader sees each shape's label drawn at its centre by default
 * (`labelsOnShapes`, specs 1.69.0; on by default since 1.70.0, so written only when off).
 */
export function ClosedShapeConfigEditor<Config extends ClosedLabelled>(
  props: ConfigEditorProps<Config>,
) {
  const intl = useIntl();
  const { value, onChange } = props;
  return (
    <div className="flex flex-col gap-4">
      <LabelsConfigEditor {...props} />
      <div className="flex flex-col gap-1" data-guide="labels-on-shapes">
        <Checkbox
          isSelected={value.labelsOnShapes !== false}
          onChange={(on) => {
            const { labelsOnShapes: _, ...rest } = value;
            onChange({ ...rest, ...(!on && { labelsOnShapes: false }) } as unknown as Config);
          }}
        >
          {intl.formatMessage(messages.onShapes)}
        </Checkbox>
        <p className="text-sm text-fg-muted">{intl.formatMessage(messages.onShapesHelp)}</p>
      </div>
    </div>
  );
}
