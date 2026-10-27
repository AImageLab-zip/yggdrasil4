import type {
  ConfigEditorProps,
  DisplayProps,
  InputProps,
  TextLookup,
} from "@yggdrasil/plugin-api";
import type { OntologyTerm, OntologyTermBody, OntologyTermConfig } from "@yggdrasil/specs";
import {
  Button,
  Checkbox,
  ComboBox,
  IconButton,
  SelectItem,
  TextArea,
  TextField,
} from "@yggdrasil/ui";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  search: { id: "ontology.search", defaultMessage: "Search by meaning or code" },
  noMatch: { id: "ontology.noMatch", defaultMessage: "No term matches." },
  add: { id: "ontology.add", defaultMessage: "Add a term" },
  terms: { id: "ontology.terms", defaultMessage: "Code list" },
  meaning: { id: "ontology.meaning", defaultMessage: "Meaning" },
  id: { id: "ontology.id", defaultMessage: "ID" },
  system: { id: "ontology.system", defaultMessage: "Code system" },
  code: { id: "ontology.code", defaultMessage: "Code" },
  display: { id: "ontology.display", defaultMessage: "Code display" },
  addTerm: { id: "ontology.addTerm", defaultMessage: "Add" },
  multiple: { id: "ontology.multiple", defaultMessage: "Readers may pick several terms" },
  import: { id: "ontology.import", defaultMessage: "Import terms" },
  importHelp: {
    id: "ontology.importHelp",
    defaultMessage:
      "One term per line: system, code, meaning, separated by commas or tabs (SNOMED CT: http://snomed.info/sct; RadLex: http://radlex.org). Imported terms are appended.",
  },
  importRun: { id: "ontology.importRun", defaultMessage: "Append terms" },
  systemHelp: {
    id: "ontology.systemHelp",
    defaultMessage:
      "The code system's URI: http://snomed.info/sct for SNOMED CT, http://radlex.org for RadLex, or the project's own.",
  },
  idInvalid: {
    id: "ontology.idInvalid",
    defaultMessage:
      "Start with a letter or digit; then letters, digits, dot, underscore or hyphen.",
  },
  idDuplicate: { id: "ontology.idDuplicate", defaultMessage: "This ID is already used." },
});

const rowMessages = {
  row: defineMessage<{ position: number }>({
    id: "ontology.row",
    defaultMessage: "Term {position, number}",
  }),
  moveUp: defineMessage<{ name: string }>({
    id: "ontology.moveUp",
    defaultMessage: "Move {name} up",
  }),
  moveDown: defineMessage<{ name: string }>({
    id: "ontology.moveDown",
    defaultMessage: "Move {name} down",
  }),
  remove: defineMessage<{ name: string }>({
    id: "ontology.remove",
    defaultMessage: "Remove {name}",
  }),
  removeTerm: defineMessage<{ name: string }>({
    id: "ontology.removeTerm",
    defaultMessage: "Remove {name}",
  }),
  imported: defineMessage<{ count: number; skipped: number }>({
    id: "ontology.imported",
    defaultMessage:
      "{count, plural, one {# term appended} other {# terms appended}}{skipped, plural, =0 {} one {; # line skipped} other {; # lines skipped}}.",
  }),
};

/** `localId` in `specs/common`. */
const LOCAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A short name for a code system: SNOMED CT and RadLex by their names, others as given. */
export function systemName(system: string): string {
  if (system === "http://snomed.info/sct") return "SNOMED CT";
  if (system === "http://radlex.org" || system.startsWith("http://radlex.org/")) return "RadLex";
  if (system === "http://loinc.org") return "LOINC";
  return system;
}

/** What a term shows: its meaning, its code and its system. */
function TermText({ term, text }: { term: OntologyTerm; text: TextLookup }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="truncate">{text(term.name)}</span>
      <span className="ms-auto shrink-0 font-mono text-xs text-fg-muted">
        {systemName(term.code.system)} {term.code.code}
      </span>
    </span>
  );
}

/** What the picker searches: the meaning, the code, its display and its system's name. */
const searchText = (term: OntologyTerm, text: TextLookup) =>
  [text(term.name), term.code.code, term.code.display ?? "", systemName(term.code.system)]
    .join(" ")
    .toLowerCase();

/** The most terms the picker lists at once: typing narrows a long code list. */
const SHOWN = 200;

interface TermPickerProps {
  readonly terms: readonly OntologyTerm[];
  readonly text: TextLookup;
  readonly selected: string | null;
  readonly onPick: (id: string | null) => void;
  readonly label: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly errorMessage?: string;
  readonly disabledKeys?: readonly string[];
}

/**
 * A combo box over the code list that matches every typed word against a term's meaning, code
 * and system (so `RID38` or `nodule` find their terms), and shows the picked term's meaning.
 */
function TermPicker({
  terms,
  text,
  selected,
  onPick,
  label,
  required,
  disabled,
  errorMessage,
  disabledKeys,
}: TermPickerProps) {
  const intl = useIntl();
  const nameOf = (id: string | null) => {
    const term = terms.find((item) => item.id === id);
    return term ? text(term.name) : "";
  };
  // The fully controlled combo box: the text and the pick together, so a pick sets the text to
  // the term's meaning in the same update (the list then stays closed).
  const [field, setField] = useState({ key: selected, input: nameOf(selected) });
  const [seen, setSeen] = useState(selected);
  if (seen !== selected) {
    // The value changed (a pick, an undo, another tab's save): show it.
    setSeen(selected);
    setField({ key: selected, input: nameOf(selected) });
  }
  const words = field.input.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // The picked term's own meaning lists every term, as an empty box does.
  const all = field.input === nameOf(field.key);
  const items = terms
    .map((term) => ({ term, id: term.id, search: searchText(term, text) }))
    .filter((item) => all || words.every((word) => item.search.includes(word)))
    .slice(0, SHOWN);
  return (
    <ComboBox
      label={label}
      isRequired={required}
      isDisabled={disabled}
      errorMessage={errorMessage}
      isInvalid={errorMessage !== undefined}
      validationBehavior="aria"
      placeholder={intl.formatMessage(messages.search)}
      emptyText={intl.formatMessage(messages.noMatch)}
      items={items}
      inputValue={field.input}
      onInputChange={(input) =>
        setField((previous) => ({ key: input === "" ? null : previous.key, input }))
      }
      selectedKey={field.key}
      onSelectionChange={(key) => {
        const id = key === null ? null : String(key);
        // A pick shows its meaning; a cleared pick keeps what the reader is typing.
        setField((previous) => ({ key: id, input: id === null ? previous.input : nameOf(id) }));
        if (id !== selected) onPick(id);
      }}
      disabledKeys={disabledKeys}
      data-guide="ontology-picker"
    >
      {(item) => (
        <SelectItem id={item.id} textValue={text(item.term.name)}>
          <TermText term={item.term} text={text} />
        </SelectItem>
      )}
    </ComboBox>
  );
}

/**
 * Ontology term: a searchable picker over the task's code list. A single-term task picks one;
 * a task that allows several lists the picked terms, each with a remove button, above the picker.
 */
export function OntologyTermInput({
  config,
  value,
  onChange,
  label,
  required,
  disabled,
  errorMessage,
  text,
}: InputProps<OntologyTermBody, OntologyTermConfig>) {
  const intl = useIntl();
  const picked: readonly string[] = value?.terms ?? [];
  const byId = new Map(config.terms.map((term) => [term.id, term]));
  const shownName = (id: string) => {
    const term = byId.get(id);
    return term ? text(term.name) : id;
  };
  const field = { terms: config.terms, text, required, disabled, errorMessage };

  if (!config.multiple) {
    return (
      <TermPicker
        {...field}
        label={label}
        selected={picked[0] ?? null}
        onPick={(id) => onChange(id === null ? undefined : { terms: [id] })}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-guide="ontology-terms">
          {picked.map((id) => (
            <li
              key={id}
              className="flex items-center gap-1 rounded-control border border-line bg-subtle ps-2 text-sm"
            >
              {byId.has(id) ? <TermText term={byId.get(id) as OntologyTerm} text={text} /> : id}
              <IconButton
                icon={X}
                label={intl.formatMessage(rowMessages.removeTerm, { name: shownName(id) })}
                isDisabled={disabled}
                onPress={() => {
                  const rest = picked.filter((term) => term !== id);
                  const [first, ...others] = rest;
                  onChange(first === undefined ? undefined : { terms: [first, ...others] });
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <TermPicker
        {...field}
        // A new picker after each pick: it closes and starts empty.
        key={picked.join(" ")}
        label={picked.length > 0 ? intl.formatMessage(messages.add) : label}
        selected={null}
        disabledKeys={picked}
        onPick={(id) => {
          if (id === null || picked.includes(id)) return;
          const [first = id, ...others] = picked;
          onChange({ terms: picked.length === 0 ? [id] : [first, ...others, id] });
        }}
      />
    </div>
  );
}

/** The picked terms as text, each with its code (an unknown ID as it is). */
export function OntologyTermDisplay({
  config,
  value,
  text,
}: DisplayProps<OntologyTermBody, OntologyTermConfig>) {
  const byId = new Map(config.terms.map((term) => [term.id, term]));
  return (
    <ul className="flex flex-col gap-0.5" data-guide="ontology-terms">
      {value.terms.map((id) => {
        const term = byId.get(id);
        return <li key={id}>{term ? <TermText term={term} text={text} /> : id}</li>;
      })}
    </ul>
  );
}

/** Parses import lines `system, code, meaning` (commas or tabs); returns terms and skipped lines. */
export function parseTerms(
  input: string,
  taken: ReadonlySet<string>,
): { terms: OntologyTerm[]; skipped: number } {
  const terms: OntologyTerm[] = [];
  const used = new Set(taken);
  let skipped = 0;
  for (const line of input.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const separator = line.includes("\t") ? "\t" : ",";
    const [system = "", code = "", ...rest] = line.split(separator).map((part) => part.trim());
    const meaning = rest.join(separator === "," ? ", " : " ").trim();
    if (!system || !code || !meaning || system.length > 256 || code.length > 128) {
      skipped += 1;
      continue;
    }
    // The ID derives from the code: readable, and stable when the list is imported again.
    const base = code.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "") || "term";
    let id = base.slice(0, 64);
    for (let n = 2; used.has(id); n++) id = `${base.slice(0, 60)}-${n}`;
    used.add(id);
    terms.push({ id, name: meaning.slice(0, 256), code: { system, code } });
  }
  return { terms, skipped };
}

/**
 * The code list's editor: a row per term (meaning, ID, system, code, display), reordering, adding
 * and removing (one stays), an import of pasted lines, and whether readers may pick several.
 */
export function OntologyTermEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<OntologyTermConfig>) {
  const intl = useIntl();
  const [pasted, setPasted] = useState("");
  const [report, setReport] = useState<string | null>(null);
  const terms = value.terms as readonly OntologyTerm[];
  const set = (next: readonly OntologyTerm[]) =>
    // The generated type is a tuple of the schema's `minItems`; the host validates the config.
    onChange({ ...value, terms: next as OntologyTermConfig["terms"] });
  const update = (index: number, change: Partial<OntologyTerm>) =>
    set(terms.map((term, i) => (i === index ? { ...term, ...change } : term)));
  const setCode = (index: number, change: Partial<OntologyTerm["code"]>) => {
    const term = terms[index];
    if (!term) return;
    const { display, ...parts } = { ...term.code, ...change };
    update(index, { code: display ? { ...parts, display } : parts });
  };
  const move = (from: number, to: number) => {
    const next = [...terms];
    const [term] = next.splice(from, 1);
    if (term) next.splice(to, 0, term);
    set(next);
  };
  const add = () => {
    const used = new Set(terms.map((t) => t.id));
    let n = terms.length + 1;
    while (used.has(`term-${n}`)) n++;
    set([...terms, { id: `term-${n}`, name: "", code: { system: "", code: "" } }]);
  };
  const idError = (index: number, id: string) => {
    if (!LOCAL_ID.test(id)) return intl.formatMessage(messages.idInvalid);
    if (terms.findIndex((t) => t.id === id) !== index) {
      return intl.formatMessage(messages.idDuplicate);
    }
    return undefined;
  };
  const runImport = () => {
    const { terms: added, skipped } = parseTerms(pasted, new Set(terms.map((t) => t.id)));
    if (added.length > 0) set([...terms, ...added]);
    setReport(intl.formatMessage(rowMessages.imported, { count: added.length, skipped }));
    setPasted("");
  };

  return (
    <div className="flex flex-col gap-3" data-guide="ontology-editor">
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-fg">
          {intl.formatMessage(messages.terms)}
        </legend>
        <ol className="flex flex-col gap-2">
          {terms.map((term, index) => {
            const name = typeof term.name === "string" ? term.name : text(term.name);
            const shown = name || intl.formatMessage(rowMessages.row, { position: index + 1 });
            const error = idError(index, term.id);
            return (
              // Keyed by position: keying by the ID would remount a row while its ID is typed.
              <li key={index} className="flex flex-col gap-2 rounded-panel border border-line p-2">
                <div className="flex flex-wrap items-start gap-2">
                  <TextField
                    label={intl.formatMessage(messages.meaning)}
                    value={name}
                    onChange={(meaning) => update(index, { name: meaning })}
                    isRequired
                    validationBehavior="aria"
                    className="min-w-32 flex-[2]"
                  />
                  <TextField
                    label={intl.formatMessage(messages.id)}
                    value={term.id}
                    onChange={(id) => update(index, { id })}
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
                      isDisabled={index === terms.length - 1}
                      onPress={() => move(index, index + 1)}
                    />
                    <IconButton
                      icon={Trash2}
                      label={intl.formatMessage(rowMessages.remove, { name: shown })}
                      isDisabled={terms.length <= 1}
                      onPress={() => set(terms.filter((_, i) => i !== index))}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <TextField
                    label={intl.formatMessage(messages.system)}
                    value={term.code.system}
                    onChange={(system) => setCode(index, { system })}
                    isRequired
                    validationBehavior="aria"
                    maxLength={256}
                    className="min-w-40 flex-[2]"
                  />
                  <TextField
                    label={intl.formatMessage(messages.code)}
                    value={term.code.code}
                    onChange={(code) => setCode(index, { code })}
                    mono
                    isRequired
                    validationBehavior="aria"
                    maxLength={128}
                    className="min-w-24 flex-1"
                  />
                  <TextField
                    label={intl.formatMessage(messages.display)}
                    value={term.code.display ?? ""}
                    onChange={(display) => setCode(index, { display })}
                    maxLength={256}
                    className="min-w-32 flex-[2]"
                  />
                </div>
              </li>
            );
          })}
        </ol>
        <p className="text-xs text-fg-muted">{intl.formatMessage(messages.systemHelp)}</p>
        <Button onPress={add} className="self-start">
          <Plus aria-hidden />
          {intl.formatMessage(messages.addTerm)}
        </Button>
      </fieldset>
      <div className="flex flex-col gap-2">
        <TextArea
          label={intl.formatMessage(messages.import)}
          description={intl.formatMessage(messages.importHelp)}
          value={pasted}
          onChange={setPasted}
          rows={3}
        />
        <Button onPress={runImport} isDisabled={pasted.trim() === ""} className="self-start">
          {intl.formatMessage(messages.importRun)}
        </Button>
        {report && (
          <p role="status" className="text-xs text-fg-muted">
            {report}
          </p>
        )}
      </div>
      <Checkbox
        isSelected={value.multiple ?? false}
        onChange={(multiple) => {
          const { multiple: _, ...rest } = value;
          onChange(multiple ? { ...rest, multiple } : rest);
        }}
      >
        {intl.formatMessage(messages.multiple)}
      </Checkbox>
    </div>
  );
}
