import type { TextLookup } from "@yggdrasil/plugin-api";
import type { Option } from "@yggdrasil/specs";
import { Button, IconButton, TextField } from "@yggdrasil/ui";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRef } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  name: { id: "classification.optionName", defaultMessage: "Name" },
  id: { id: "classification.optionId", defaultMessage: "ID" },
  idHelp: {
    id: "classification.optionIdHelp",
    defaultMessage: "Letters, digits, . _ -",
  },
  idInvalid: {
    id: "classification.optionIdInvalid",
    defaultMessage: "Start with a letter or digit; then letters, digits, . _ -",
  },
  idDuplicate: {
    id: "classification.optionIdDuplicate",
    defaultMessage: "This ID is already used.",
  },
  add: { id: "classification.addOption", defaultMessage: "Add" },
  codeDisplay: { id: "classification.codeDisplay", defaultMessage: "Code display" },
});

const rowMessages = {
  code: defineMessage<{ system: string; code: string }>({
    id: "classification.optionCode",
    defaultMessage: "Code {code} of {system}",
  }),
  moveUp: defineMessage<{ name: string }>({
    id: "classification.moveOptionUp",
    defaultMessage: "Move {name} up",
  }),
  moveDown: defineMessage<{ name: string }>({
    id: "classification.moveOptionDown",
    defaultMessage: "Move {name} down",
  }),
  remove: defineMessage<{ name: string }>({
    id: "classification.removeOption",
    defaultMessage: "Remove {name}",
  }),
  row: defineMessage<{ position: number }>({
    id: "classification.optionRow",
    defaultMessage: "Option {position, number}",
  }),
};

/** `localId` in `specs/common`. */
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

export interface OptionsEditorProps {
  /** Names the list, for example "Options" or "Levels, lowest first". */
  label: string;
  options: readonly Option[];
  onChange: (options: Option[]) => void;
  /** The schema's `minItems`: removing stops there. */
  min: number;
  text: TextLookup;
  /** New rows get the ID `<idPrefix>-N`; `option` by default. */
  idPrefix?: string;
  /** The add button's text; "Add" by default. */
  addLabel?: string;
}

/**
 * Edits an ordered option list: name and ID per row, reordering, adding and removing; the
 * `display` of an option's ontology code, when it has one. Fields it does not edit (the code's
 * system and code, the guideline) are kept. The wizard also edits timepoints and
 * sequences with it, which are the same `{ id, name }` rows. IDs are checked here so mistakes show at the
 * row; the host still validates the whole config.
 */
export function OptionsEditor({
  label,
  options,
  onChange,
  min,
  text,
  idPrefix = "option",
  addLabel,
}: OptionsEditorProps) {
  const intl = useIntl();
  // The IDs of rows added here, which follow their names until an ID is typed.
  const automatic = useRef(new Set<string>()).current;
  const update = (index: number, change: Partial<Option>) =>
    onChange(options.map((option, i) => (i === index ? { ...option, ...change } : option)));
  const rename = (index: number, name: string) => {
    const option = options[index];
    if (!option) return;
    const id = idFollowingName(
      option,
      name,
      idPrefix,
      options.map((o) => o.id),
      automatic,
    );
    update(index, id ? { name, id } : { name });
  };
  const setDisplay = (index: number, display: string) =>
    onChange(
      options.map((option, i) => {
        if (i !== index || !option.code) return option;
        const { display: _, ...code } = option.code;
        return { ...option, code: display ? { ...code, display } : code };
      }),
    );
  const move = (from: number, to: number) => {
    const next = [...options];
    const [option] = next.splice(from, 1);
    if (option) next.splice(to, 0, option);
    onChange(next);
  };
  const add = () => {
    const used = new Set(options.map((o) => o.id));
    let n = options.length + 1;
    while (used.has(`${idPrefix}-${n}`)) n++;
    automatic.add(`${idPrefix}-${n}`);
    onChange([...options, { id: `${idPrefix}-${n}`, name: "" }]);
  };
  const idError = (index: number, id: string) => {
    if (!LOCAL_ID.test(id)) return intl.formatMessage(messages.idInvalid);
    if (options.findIndex((o) => o.id === id) !== index) {
      return intl.formatMessage(messages.idDuplicate);
    }
    return undefined;
  };

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-xs font-medium text-fg">{label}</legend>
      <ol className="flex flex-col gap-2">
        {options.map((option, index) => {
          // Rows are keyed by position: keying by the ID would remount a row while its ID is typed.
          const name = typeof option.name === "string" ? option.name : text(option.name);
          const shown = name || intl.formatMessage(rowMessages.row, { position: index + 1 });
          const error = idError(index, option.id);
          return (
            <li key={index} className="flex flex-wrap items-start gap-2">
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
                value={option.id}
                onChange={(id) => {
                  // A typed ID is the admin's own: it no longer follows the name.
                  automatic.delete(option.id);
                  update(index, { id });
                }}
                mono
                isRequired
                isInvalid={error !== undefined}
                errorMessage={error}
                validationBehavior="aria"
                className="min-w-24 flex-1"
              />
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
                  isDisabled={index === options.length - 1}
                  onPress={() => move(index, index + 1)}
                />
                <IconButton
                  icon={Trash2}
                  label={intl.formatMessage(rowMessages.remove, { name: shown })}
                  isDisabled={options.length <= min}
                  onPress={() => onChange(options.filter((_, i) => i !== index))}
                />
              </div>
              {option.code && (
                <TextField
                  label={intl.formatMessage(messages.codeDisplay)}
                  description={intl.formatMessage(rowMessages.code, {
                    code: option.code.code,
                    system: option.code.system,
                  })}
                  value={option.code.display ?? ""}
                  onChange={(display) => setDisplay(index, display)}
                  maxLength={256}
                  className="w-full"
                />
              )}
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-fg-muted">{intl.formatMessage(messages.idHelp)}</p>
      <Button onPress={add} className="self-start">
        <Plus aria-hidden />
        {addLabel ?? intl.formatMessage(messages.add)}
      </Button>
    </fieldset>
  );
}
