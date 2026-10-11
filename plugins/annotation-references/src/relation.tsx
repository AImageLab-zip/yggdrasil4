import {
  type ConfigEditorProps,
  type InputProps,
  type LinkableAnnotation,
  useAnnotationServices,
} from "@yggdrasil/plugin-api";
import type {
  RelationLink,
  RelationLinkBody,
  RelationLinkConfig,
  RelationType,
} from "@yggdrasil/specs";
import { Button, Checkbox, IconButton, Select, SelectItem, TextField } from "@yggdrasil/ui";
import { ArrowDown, ArrowLeftRight, ArrowRight, ArrowUp, Link2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  from: { id: "relation.from", defaultMessage: "From" },
  relation: { id: "relation.relation", defaultMessage: "Relation" },
  to: { id: "relation.to", defaultMessage: "To" },
  add: { id: "relation.add", defaultMessage: "Add link" },
  none: { id: "relation.none", defaultMessage: "No links yet." },
  nothing: {
    id: "relation.nothing",
    defaultMessage: "Nothing to link yet: annotate this patient's images first.",
  },
  unavailable: {
    id: "relation.unavailable",
    defaultMessage: "Links are made in the task panel.",
  },
  unknown: { id: "relation.unknown", defaultMessage: "An annotation you cannot see" },
  relations: { id: "relation.relations", defaultMessage: "Relations" },
  name: { id: "relation.name", defaultMessage: "Name" },
  id: { id: "relation.id", defaultMessage: "ID" },
  symmetric: { id: "relation.symmetric", defaultMessage: "Reads the same both ways" },
  addRelation: { id: "relation.addRelation", defaultMessage: "Add" },
  tasks: { id: "relation.tasks", defaultMessage: "Tasks it links" },
  tasksHelp: {
    id: "relation.tasksHelp",
    defaultMessage: "Task IDs separated by commas; empty links any annotation of the patient.",
  },
  idInvalid: {
    id: "relation.idInvalid",
    defaultMessage:
      "Start with a letter or digit; then letters, digits, dot, underscore or hyphen.",
  },
  idDuplicate: { id: "relation.idDuplicate", defaultMessage: "This ID is already used." },
});

const rowMessages = {
  link: defineMessage<{ from: string; relation: string; to: string }>({
    id: "relation.link",
    defaultMessage: "{from} {relation} {to}",
  }),
  removeLink: defineMessage<{ link: string }>({
    id: "relation.removeLink",
    defaultMessage: "Remove link: {link}",
  }),
  row: defineMessage<{ position: number }>({
    id: "relation.row",
    defaultMessage: "Relation {position, number}",
  }),
  moveUp: defineMessage<{ name: string }>({
    id: "relation.moveUp",
    defaultMessage: "Move {name} up",
  }),
  moveDown: defineMessage<{ name: string }>({
    id: "relation.moveDown",
    defaultMessage: "Move {name} down",
  }),
  remove: defineMessage<{ name: string }>({
    id: "relation.remove",
    defaultMessage: "Remove {name}",
  }),
};

/** `localId` in `specs/common`. */
const LOCAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The annotations a task's links may join: those of its `tasks`, or any. */
export function candidates(
  linkable: readonly LinkableAnnotation[],
  config: RelationLinkConfig,
): LinkableAnnotation[] {
  const tasks = config.tasks ? new Set<string>(config.tasks) : undefined;
  return linkable.filter((annotation) => !tasks || tasks.has(annotation.taskId));
}

/** One end of a link, as the reader sees it. */
function End({ annotation, fallback }: { annotation?: LinkableAnnotation; fallback: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{annotation?.label ?? fallback}</span>
      {annotation?.description && (
        <span className="truncate text-xs text-fg-muted">{annotation.description}</span>
      )}
    </span>
  );
}

/**
 * Relation (spec §6, the link tool): the reader's links, each from one annotation to another
 * with a relation of the task, and a row to add one. The annotations come from the host
 * (`linkable`): those of the patient the reader may see, of the task's `tasks`.
 */
export function RelationInput({
  config,
  value,
  onChange,
  label,
  required,
  disabled,
  errorMessage,
  text,
}: InputProps<RelationLinkBody, RelationLinkConfig>) {
  const intl = useIntl();
  const services = useAnnotationServices();
  const links = value?.links ?? [];
  const pool = candidates(services.linkable ?? [], config);
  const byId = new Map((services.linkable ?? []).map((annotation) => [annotation.id, annotation]));
  const relations = new Map(config.relations.map((relation) => [relation.id, relation]));
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [relation, setRelation] = useState<string | null>(config.relations[0]?.id ?? null);
  const unknown = intl.formatMessage(messages.unknown);
  const describe = (link: RelationLink) =>
    intl.formatMessage(rowMessages.link, {
      from: byId.get(link.from)?.label ?? unknown,
      relation: (() => {
        const found = relations.get(link.relation);
        return found ? text(found.name) : link.relation;
      })(),
      to: byId.get(link.to)?.label ?? unknown,
    });
  const set = (next: readonly RelationLink[]) => {
    const [first, ...rest] = next;
    onChange(first === undefined ? undefined : { links: [first, ...rest] });
  };
  const canAdd = !disabled && from !== null && to !== null && relation !== null && from !== to;
  const add = () => {
    if (!canAdd) return;
    const link = { relation, from, to };
    const symmetric = relations.get(relation)?.symmetric ?? false;
    const same = (other: RelationLink) =>
      other.relation === relation &&
      ((other.from === from && other.to === to) ||
        (symmetric && other.from === to && other.to === from));
    if (!links.some(same)) set([...links, link]);
    setFrom(null);
    setTo(null);
  };
  const choices = (exclude: string | null) =>
    pool.map((annotation) => (
      <SelectItem
        key={annotation.id}
        id={annotation.id}
        textValue={`${annotation.label} ${annotation.description ?? ""}`}
        isDisabled={annotation.id === exclude}
      >
        <End annotation={annotation} fallback={unknown} />
      </SelectItem>
    ));

  return (
    <fieldset
      className="flex min-w-0 flex-col gap-2"
      aria-invalid={errorMessage !== undefined || undefined}
      data-guide="relation-links"
    >
      <legend className="mb-1 text-xs font-medium text-fg">
        {label}
        {required && <span aria-hidden> *</span>}
      </legend>
      {links.length === 0 ? (
        <p className="text-sm text-fg-muted">{intl.formatMessage(messages.none)}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {links.map((link) => {
            const symmetric = relations.get(link.relation)?.symmetric ?? false;
            const Arrow = symmetric ? ArrowLeftRight : ArrowRight;
            const found = relations.get(link.relation);
            return (
              <li
                key={`${link.relation}:${link.from}:${link.to}`}
                className="flex items-center gap-2 rounded-control border border-line p-1.5 text-sm"
                data-guide="relation-link"
              >
                <End annotation={byId.get(link.from)} fallback={unknown} />
                <span className="flex shrink-0 items-center gap-1 text-xs text-fg-muted">
                  <Arrow aria-hidden className="size-3.5" />
                  {found ? text(found.name) : link.relation}
                </span>
                <End annotation={byId.get(link.to)} fallback={unknown} />
                <IconButton
                  icon={Trash2}
                  className="ms-auto"
                  label={intl.formatMessage(rowMessages.removeLink, { link: describe(link) })}
                  isDisabled={disabled}
                  onPress={() => set(links.filter((other) => other !== link))}
                />
              </li>
            );
          })}
        </ul>
      )}
      {errorMessage && (
        <p className="text-xs text-error-fg" role="alert">
          {errorMessage}
        </p>
      )}
      {services.linkable === undefined ? (
        <p className="text-xs text-fg-muted">{intl.formatMessage(messages.unavailable)}</p>
      ) : pool.length < 2 ? (
        <p className="text-xs text-fg-muted">{intl.formatMessage(messages.nothing)}</p>
      ) : (
        <div className="flex flex-col gap-2 rounded-control border border-dashed border-line p-2">
          <Select
            label={intl.formatMessage(messages.from)}
            value={from}
            onChange={(key) => setFrom(key === null ? null : String(key))}
            isDisabled={disabled}
            data-guide="relation-from"
          >
            {choices(to)}
          </Select>
          <Select
            label={intl.formatMessage(messages.relation)}
            value={relation}
            onChange={(key) => setRelation(key === null ? null : String(key))}
            isDisabled={disabled}
            data-guide="relation-type"
          >
            {config.relations.map((item: RelationType) => (
              <SelectItem key={item.id} id={item.id} textValue={text(item.name)}>
                {text(item.name)}
              </SelectItem>
            ))}
          </Select>
          <Select
            label={intl.formatMessage(messages.to)}
            value={to}
            onChange={(key) => setTo(key === null ? null : String(key))}
            isDisabled={disabled}
            data-guide="relation-to"
          >
            {choices(from)}
          </Select>
          <Button
            onPress={add}
            isDisabled={!canAdd}
            className="self-start"
            data-guide="relation-add"
          >
            <Link2 aria-hidden />
            {intl.formatMessage(messages.add)}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

/**
 * The relation task's editor: its relation types (name, ID, whether it reads the same both ways;
 * codes and guidelines are kept) and the IDs of the tasks whose annotations it links.
 */
export function RelationEditor({ value, onChange, text }: ConfigEditorProps<RelationLinkConfig>) {
  const intl = useIntl();
  const relations = value.relations as readonly RelationType[];
  const [tasksText, setTasksText] = useState((value.tasks ?? []).join(", "));
  const set = (next: readonly RelationType[]) =>
    // The generated type is a tuple of the schema's `minItems`; the host validates the config.
    onChange({ ...value, relations: next as RelationLinkConfig["relations"] });
  const update = (index: number, change: Partial<RelationType>) =>
    set(relations.map((relation, i) => (i === index ? { ...relation, ...change } : relation)));
  const move = (from: number, to: number) => {
    const next = [...relations];
    const [relation] = next.splice(from, 1);
    if (relation) next.splice(to, 0, relation);
    set(next);
  };
  const add = () => {
    const used = new Set(relations.map((r) => r.id));
    let n = relations.length + 1;
    while (used.has(`relation-${n}`)) n++;
    set([...relations, { id: `relation-${n}`, name: "" }]);
  };
  const idError = (index: number, id: string) => {
    if (!LOCAL_ID.test(id)) return intl.formatMessage(messages.idInvalid);
    if (relations.findIndex((r) => r.id === id) !== index) {
      return intl.formatMessage(messages.idDuplicate);
    }
    return undefined;
  };
  const setTasks = (input: string) => {
    setTasksText(input);
    const ids = [
      ...new Set(
        input
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    ];
    const { tasks: _, ...rest } = value;
    const [first, ...others] = ids;
    onChange(first === undefined ? rest : { ...rest, tasks: [first, ...others] });
  };

  return (
    <div className="flex flex-col gap-3" data-guide="relation-editor">
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-fg">
          {intl.formatMessage(messages.relations)}
        </legend>
        <ol className="flex flex-col gap-2">
          {relations.map((relation, index) => {
            const name = typeof relation.name === "string" ? relation.name : text(relation.name);
            const shown = name || intl.formatMessage(rowMessages.row, { position: index + 1 });
            const error = idError(index, relation.id);
            return (
              // Keyed by position: keying by the ID would remount a row while its ID is typed.
              <li key={index} className="flex flex-wrap items-end gap-2">
                <TextField
                  label={intl.formatMessage(messages.name)}
                  value={name}
                  onChange={(next) => update(index, { name: next })}
                  isRequired
                  validationBehavior="aria"
                  className="min-w-32 flex-[2]"
                />
                <TextField
                  label={intl.formatMessage(messages.id)}
                  value={relation.id}
                  onChange={(id) => update(index, { id })}
                  mono
                  isRequired
                  isInvalid={error !== undefined}
                  errorMessage={error}
                  validationBehavior="aria"
                  className="min-w-24 flex-1"
                />
                <Checkbox
                  isSelected={relation.symmetric ?? false}
                  onChange={(symmetric) => {
                    const { symmetric: _, ...rest } = relation;
                    set(
                      relations.map((item, i) =>
                        i === index ? (symmetric ? { ...rest, symmetric } : rest) : item,
                      ),
                    );
                  }}
                  className="h-control"
                >
                  {intl.formatMessage(messages.symmetric)}
                </Checkbox>
                <div className="flex items-center">
                  <IconButton
                    icon={ArrowUp}
                    label={intl.formatMessage(rowMessages.moveUp, { name: shown })}
                    isDisabled={index === 0}
                    onPress={() => move(index, index - 1)}
                  />
                  <IconButton
                    icon={ArrowDown}
                    label={intl.formatMessage(rowMessages.moveDown, { name: shown })}
                    isDisabled={index === relations.length - 1}
                    onPress={() => move(index, index + 1)}
                  />
                  <IconButton
                    icon={Trash2}
                    label={intl.formatMessage(rowMessages.remove, { name: shown })}
                    isDisabled={relations.length <= 1}
                    onPress={() => set(relations.filter((_, i) => i !== index))}
                  />
                </div>
              </li>
            );
          })}
        </ol>
        <Button onPress={add} className="self-start">
          <Plus aria-hidden />
          {intl.formatMessage(messages.addRelation)}
        </Button>
      </fieldset>
      <TextField
        label={intl.formatMessage(messages.tasks)}
        description={intl.formatMessage(messages.tasksHelp)}
        value={tasksText}
        onChange={setTasks}
        mono
      />
    </div>
  );
}
