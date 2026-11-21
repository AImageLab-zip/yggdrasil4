/**
 * Step 6, processors (spec §10, §11 step 6): the manifest's processor entries, each with its
 * trigger, its access, the tasks its inputs read (stacked processors, contracts 1.34.0) and the
 * tasks its outputs write. An entry is added from the processor's
 * descriptor, which fixes its access and the triggers it supports and binds each output to a
 * task of its type (a new task when the manifest has none). Registering a processor (its
 * descriptor, keys and token) needs the entry in the published manifest; the registrations of
 * a published manifest are managed below the entries.
 *
 * The installation's catalog lists the processors it offers, one line each (the section's title
 * says who offers them): adding one makes the entry from the catalog's descriptor bytes exactly
 * as a descriptor file would, and keeps them on the device for the register dialog.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Manifest, ProcessorDescriptor, ProcessorOutputBinding } from "@yggdrasil/specs";
import {
  Button,
  EmptyState,
  LABEL_PALETTE,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  TextField,
} from "@yggdrasil/ui";
import { Check, FileUp, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { FileTrigger } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { registry } from "../plugins.ts";
import { descriptorOf, processorsQuery } from "../processors/api.ts";
import { DescriptorDetails, DetailsDisclosure } from "../processors/CatalogDetails.tsx";
import { type OfferedProcessor, offeredProcessorsQuery } from "../processors/catalog.ts";
import {
  bindable,
  entryIdOf,
  inputBindable,
  isProblem,
  isSeriesOutput,
  missingLabels,
  newEntry,
  type ParsedDescriptor,
  parseDescriptor,
  requiredInputs,
} from "../processors/descriptor.ts";
import { keepDescriptor, keptDescriptorsQuery } from "../processors/keptDescriptors.ts";
import { AccessBadge } from "../processors/ProcessorBadges.tsx";
import { ProcessorsPanel } from "../processors/ProcessorsPanel.tsx";
import { inputProblemText } from "../processors/RegisterDialog.tsx";
import { ItemList, useSelectedItem } from "./ItemList.tsx";
import { IdField, ItemCard, initialConfig, moveItem, useText } from "./items.tsx";
import { problemsAt } from "./manifest.ts";
import { type Draft, type DraftProcessor, type DraftTask, freshId, useDraft } from "./model.ts";
import { Notice, ReadOnly, Section, type WizardState } from "./parts.tsx";

const messages = defineMessages({
  entriesTitle: { id: "wizard.processors.entriesTitle", defaultMessage: "Processor entries" },
  entriesText: {
    id: "wizard.processors.entriesText",
    defaultMessage:
      "An entry enables one processor for the project; its descriptor says what it reads and writes. Register it once the manifest is published, here or on the Processors page.",
  },
  none: { id: "wizard.processors.none", defaultMessage: "No processor entry." },
  noneNext: {
    id: "wizard.processors.noneNext",
    defaultMessage: "Optional. Add one from its descriptor file, now or later.",
  },
  add: { id: "wizard.processors.add", defaultMessage: "Add from a descriptor file" },
  notUsed: { id: "wizard.processors.notUsed", defaultMessage: "Not used" },
  trigger: { id: "wizard.processors.trigger", defaultMessage: "Trigger" },
  manual: {
    id: "wizard.processors.manual",
    defaultMessage: "Manual: members run it on a selection",
  },
  onUpload: {
    id: "wizard.processors.onUpload",
    defaultMessage: "On upload: the uploader's app runs it on new series",
  },
  interactive: {
    id: "wizard.processors.interactive",
    defaultMessage:
      "Interactive: a tool in the tasks its outputs are bound to (smart segment, dictation)",
  },
  access: { id: "wizard.processors.access", defaultMessage: "Access" },
  perJob: {
    id: "wizard.processors.perJob",
    defaultMessage: "Per job: each job grants only the keys of its inputs",
  },
  fullProject: {
    id: "wizard.processors.fullProject",
    defaultMessage: "Full project: it holds the project key; every member sees a badge",
  },
  accessText: {
    id: "wizard.processors.accessText",
    defaultMessage: "Must be the access its descriptor asks for.",
  },
  name: { id: "wizard.processors.name", defaultMessage: "Display name (optional)" },
  outputs: { id: "wizard.processors.outputs", defaultMessage: "Outputs" },
  outputsText: {
    id: "wizard.processors.outputsText",
    defaultMessage: "Writes proposals into a task, or derived series into a modality entry.",
  },
  inputs: { id: "wizard.processors.inputs", defaultMessage: "Inputs" },
  inputsText: {
    id: "wizard.processors.inputsText",
    defaultMessage: "Reads one task's annotations; on upload it waits until each target has them.",
  },
  catalogTitle: {
    id: "wizard.processors.catalogTitle",
    defaultMessage: "Processors this installation offers",
  },
  catalogText: {
    id: "wizard.processors.catalogText",
    defaultMessage:
      "Adding one makes an entry from its descriptor. Its operator still registers it with their keys.",
  },
  catalogNone: {
    id: "wizard.processors.catalogNone",
    defaultMessage: "This installation offers no processors yet.",
  },
  catalogAdd: { id: "wizard.processors.catalogAdd", defaultMessage: "Add to the manifest" },
  catalogAdded: { id: "wizard.processors.catalogAdded", defaultMessage: "In the manifest" },
  unpublished: {
    id: "wizard.processors.unpublished",
    defaultMessage: "Processors are registered once the manifest that enables them is published.",
  },
});

const addedMessage = defineMessage<{ name: string; tasks: number }>({
  id: "wizard.processors.added",
  defaultMessage:
    "Added {name}.{tasks, plural, =0 {} one { One task was added for its inputs and outputs (step Annotation tasks).} other { # tasks were added for its inputs and outputs (step Annotation tasks).}}",
});
const inputMessage = defineMessage<{ input: string; type: string }>({
  id: "wizard.processors.input",
  defaultMessage: "Needs {input} ({type}) from task",
});
const outputMessage = defineMessage<{ output: string; type: string }>({
  id: "wizard.processors.output",
  defaultMessage: "Output {output} ({type})",
});
const toolMessage = defineMessage<{ output: string; type: string }>({
  id: "wizard.processors.toolIn",
  defaultMessage: "Use {output} ({type}) as a tool in",
});
const describedMessage = defineMessage<{ name: string; version: string }>({
  id: "wizard.processors.described",
  defaultMessage: "{name} {version}",
});
const entryTitle = defineMessage<{ id: string }>({
  id: "wizard.processors.entryTitle",
  defaultMessage: "Processor {id}",
});

const missingLabelsMessage = defineMessage<{ output: string; task: string; labels: string }>({
  id: "wizard.processors.missingLabels",
  defaultMessage:
    "Output {output} writes labels that task {task} lacks, so the processor's results would be refused: {labels}.",
});
const addLabelsMessage = defineMessage<{ count: number }>({
  id: "wizard.processors.addLabels",
  defaultMessage: "Add {count, plural, one {the label} other {the # labels}} to the task",
});

/** The output-binding choice that leaves an output unbound. */
const NOT_USED = "not-used";

const seriesOutputMessage = defineMessage<{ output: string; plugin: string }>({
  id: "wizard.processors.seriesOutput",
  defaultMessage: "Output {output}: new {plugin} series in",
});

/** A task for a descriptor output (or input) that no task of the manifest fits. */
function outputTask(
  draft: Draft,
  descriptor: ProcessorDescriptor,
  entryId: string,
  output: { readonly id: string; readonly labels?: readonly string[] | undefined },
  type: string,
  name = `${descriptor.name}: ${output.id}`,
): DraftTask {
  const id = freshId(
    `${entryId}-${output.id}`,
    draft.tasks.map((t) => t.id),
  );
  const level = descriptor.inputs.level;
  const modality =
    level === "series"
      ? draft.modalities.find((entry) => descriptor.inputs.modalities.includes(entry.plugin))?.id
      : undefined;
  let config = initialConfig(type);
  if (config && "labels" in config) {
    const labels = output.labels ?? [output.id];
    config = {
      labels: labels.map((label, i) => ({
        id: label,
        name: label,
        color: LABEL_PALETTE[i % LABEL_PALETTE.length],
      })),
    };
  }
  return {
    id,
    name,
    type,
    level,
    ...(modality && { modality }),
    ...(config && { config }),
  };
}

/** Adds `labels` to a labelmap task's labels, each named by its ID (as `outputTask`). */
function addLabels(task: DraftTask, labels: readonly string[]) {
  task.config ??= {};
  const config = task.config;
  const current = Array.isArray(config.labels) ? config.labels : [];
  config.labels = [
    ...current,
    ...labels.map((label, i) => ({
      id: label,
      name: label,
      color: LABEL_PALETTE[(current.length + i) % LABEL_PALETTE.length],
    })),
  ];
}

function EntryCard({
  wizard,
  entry,
  index,
  count,
  edit,
  draft,
  descriptor,
}: {
  wizard: WizardState;
  entry: DraftProcessor;
  index: number;
  count: number;
  edit: (change: (draft: Draft) => void) => void;
  draft: Draft;
  /** The entry's descriptor, when this device knows it (registered, or chosen here). */
  descriptor: ProcessorDescriptor | undefined;
}) {
  const intl = useIntl();
  const text = useText();
  const at = (change: (entry: DraftProcessor) => void) =>
    edit((d) => {
      const target = d.processors?.[index];
      if (target) change(target);
    });
  const outputs = entry.outputs ?? [];
  // The descriptor's annotation outputs the entry leaves unbound ("Not used"), when it is known.
  const unbound = (descriptor?.outputs ?? []).filter(
    (output) => !isSeriesOutput(output) && !outputs.some((b) => b.output === output.id),
  );
  const rows = [
    ...outputs.map((binding, o) => ({ binding, o })),
    ...unbound.map((output) => ({
      binding: { output: output.id } as ProcessorOutputBinding,
      o: -1,
    })),
  ];
  const inputs = entry.inputs ?? [];
  return (
    <ItemCard
      title={intl.formatMessage(entryTitle, { id: entry.id })}
      guide="wizard-processor"
      index={index}
      count={count}
      onMove={(to) => edit((d) => d.processors && moveItem(d.processors, index, to))}
      onRemove={() => edit((d) => d.processors?.splice(index, 1))}
      pointer={`/processors/${index}`}
      problems={problemsAt(wizard.shown, `/processors/${index}`)}
    >
      <div className="flex flex-wrap gap-3">
        <IdField value={entry.id} onChange={(id) => at((e) => (e.id = id))} />
        <TextField
          label={intl.formatMessage(messages.name)}
          value={entry.name === undefined ? "" : text(entry.name)}
          onChange={(name) => at((e) => (e.name = name))}
          maxLength={200}
          className="min-w-40 flex-[2]"
        />
      </div>
      <RadioGroup
        label={intl.formatMessage(messages.trigger)}
        value={entry.trigger}
        onChange={(value) => at((e) => (e.trigger = value as DraftProcessor["trigger"]))}
        data-guide="wizard-processor-trigger"
      >
        <Radio value="manual">{intl.formatMessage(messages.manual)}</Radio>
        <Radio value="on-upload">{intl.formatMessage(messages.onUpload)}</Radio>
        <Radio value="interactive">{intl.formatMessage(messages.interactive)}</Radio>
      </RadioGroup>
      <RadioGroup
        label={intl.formatMessage(messages.access)}
        description={intl.formatMessage(messages.accessText)}
        value={entry.access}
        onChange={(value) => at((e) => (e.access = value as DraftProcessor["access"]))}
      >
        <Radio value="per-job">{intl.formatMessage(messages.perJob)}</Radio>
        <Radio value="full-project">{intl.formatMessage(messages.fullProject)}</Radio>
      </RadioGroup>
      {inputs.length > 0 && (
        <fieldset className="flex flex-col gap-2 border-0 p-0" data-guide="wizard-processor-inputs">
          <legend className="text-sm font-medium">{intl.formatMessage(messages.inputs)}</legend>
          <p className="text-xs text-fg-muted">{intl.formatMessage(messages.inputsText)}</p>
          {inputs.map((binding, i) => {
            const type = draft.tasks.find((t) => t.id === binding.task)?.type;
            const candidates = type ? draft.tasks.filter((t) => t.type === type) : draft.tasks;
            return (
              <Select
                key={binding.input}
                label={intl.formatMessage(inputMessage, {
                  input: binding.input,
                  type: type ?? "?",
                })}
                value={binding.task}
                onChange={(key) =>
                  at((e) => {
                    const target = e.inputs?.[i];
                    if (target && key !== null) target.task = String(key);
                  })
                }
                data-guide="wizard-processor-input"
              >
                {candidates.map((task) => (
                  <SelectItem key={task.id} id={task.id}>
                    {`${text(task.name)} (${task.id})`}
                  </SelectItem>
                ))}
              </Select>
            );
          })}
        </fieldset>
      )}
      {rows.length > 0 && (
        <fieldset className="flex flex-col gap-2 border-0 p-0">
          <legend className="text-sm font-medium">{intl.formatMessage(messages.outputs)}</legend>
          <p className="text-xs text-fg-muted">{intl.formatMessage(messages.outputsText)}</p>
          {rows.map(({ binding, o }) => {
            if (binding.modality !== undefined) {
              // A series output (derived series, §39): the modality entry its series go to.
              const plugin = draft.modalities.find((m) => m.id === binding.modality)?.plugin;
              const entries = plugin
                ? draft.modalities.filter((m) => m.plugin === plugin)
                : draft.modalities;
              return (
                <Select
                  key={binding.output}
                  label={intl.formatMessage(seriesOutputMessage, {
                    output: binding.output,
                    plugin: plugin ?? "?",
                  })}
                  value={binding.modality}
                  onChange={(key) =>
                    at((e) => {
                      const target = e.outputs?.[o];
                      if (target && key !== null) target.modality = String(key);
                    })
                  }
                  data-guide="wizard-processor-series-output"
                >
                  {entries.map((modality) => (
                    <SelectItem key={modality.id} id={modality.id}>
                      {`${modality.name ? text(modality.name) : modality.id} (${modality.id})`}
                    </SelectItem>
                  ))}
                </Select>
              );
            }
            const task = draft.tasks.find((t) => t.id === binding.task);
            const output = descriptor?.outputs.find((o) => o.id === binding.output);
            const type =
              task?.type ?? (output && !isSeriesOutput(output) ? output.type : undefined);
            const candidates = type ? draft.tasks.filter((t) => t.type === type) : draft.tasks;
            const lacking = output && task ? missingLabels(output, task) : [];
            return (
              <div key={binding.output} className="flex flex-col gap-2">
                <Select
                  // An interactive processor's output is a tool of the task it is bound to.
                  label={intl.formatMessage(
                    entry.trigger === "interactive" ? toolMessage : outputMessage,
                    { output: binding.output, type: type ?? "?" },
                  )}
                  value={binding.task ?? NOT_USED}
                  onChange={(key) =>
                    at((e) => {
                      if (key === null) return;
                      const bindings = e.outputs ?? [];
                      if (key === NOT_USED) {
                        if (o >= 0) bindings.splice(o, 1);
                      } else if (o >= 0 && bindings[o]) {
                        bindings[o].task = String(key);
                      } else {
                        bindings.push({ output: binding.output, task: String(key) });
                      }
                      if (bindings.length > 0) e.outputs = bindings;
                      else delete e.outputs;
                    })
                  }
                  data-guide="wizard-processor-output"
                >
                  {[
                    ...candidates.map((task) => (
                      <SelectItem key={task.id} id={task.id}>
                        {`${text(task.name)} (${task.id})`}
                      </SelectItem>
                    )),
                    <SelectItem key={NOT_USED} id={NOT_USED}>
                      {intl.formatMessage(messages.notUsed)}
                    </SelectItem>,
                  ]}
                </Select>
                {output && task && lacking.length > 0 && (
                  <Notice tone="warn" guide="wizard-processor-missing-labels">
                    {intl.formatMessage(missingLabelsMessage, {
                      output: binding.output,
                      task: task.id,
                      labels: intl.formatList(lacking),
                    })}{" "}
                    <Button
                      onPress={() =>
                        edit((d) => {
                          const target = d.tasks.find((t) => t.id === task.id);
                          if (target) addLabels(target, missingLabels(output, target));
                        })
                      }
                      data-guide="wizard-processor-add-labels"
                    >
                      <Plus aria-hidden />
                      {intl.formatMessage(addLabelsMessage, { count: lacking.length })}
                    </Button>
                  </Notice>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
    </ItemCard>
  );
}

/** Whether the draft has an entry made from `descriptor` (its ID, as `entryIdOf` makes it). */
function inManifest(descriptor: ProcessorDescriptor, entries: readonly DraftProcessor[]): boolean {
  const base = entryIdOf(descriptor, []);
  return entries.some(
    ({ id }) =>
      id === base || (id.startsWith(`${base}-`) && /^\d+$/.test(id.slice(base.length + 1))),
  );
}

/**
 * The processors the installation offers, one line each: the name, the access and Add; the
 * description and the rest behind Details. One already in the draft says so instead of Add: a
 * second entry of it is for binding it to other tasks, which a descriptor file still allows.
 */
function CatalogSection({
  readOnly,
  entries: inDraft,
  onAdd,
}: {
  readOnly: boolean;
  entries: readonly DraftProcessor[];
  onAdd: (offered: OfferedProcessor) => void;
}) {
  const intl = useIntl();
  const offered = useQuery(offeredProcessorsQuery);
  const entries = offered.data ?? [];
  return (
    <Section
      title={intl.formatMessage(messages.catalogTitle)}
      guide="wizard-catalog"
      help={<FormattedMessage {...messages.catalogText} />}
    >
      {offered.isSuccess && entries.length === 0 && (
        <p className="text-sm text-fg-muted" data-guide="wizard-catalog-empty">
          <FormattedMessage {...messages.catalogNone} />
        </p>
      )}
      {entries.length > 0 && (
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => {
            const { descriptor } = entry.parsed;
            const added = inManifest(descriptor, inDraft);
            return (
              <li
                key={entry.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-line px-3 py-2"
                data-guide="wizard-catalog-entry"
              >
                <span
                  className="min-w-0 flex-1 truncate font-medium"
                  title={descriptor.description}
                >
                  {intl.formatMessage(describedMessage, {
                    name: descriptor.name,
                    version: descriptor.version,
                  })}
                </span>
                <AccessBadge access={descriptor.access} />
                {added ? (
                  <span
                    className="flex items-center gap-1 text-sm text-fg-muted"
                    data-guide="wizard-catalog-added"
                  >
                    <Check aria-hidden className="size-4" />
                    <FormattedMessage {...messages.catalogAdded} />
                  </span>
                ) : (
                  <Button
                    isDisabled={readOnly}
                    onPress={() => onAdd(entry)}
                    data-guide="wizard-catalog-add"
                  >
                    <Plus aria-hidden />
                    <FormattedMessage {...messages.catalogAdd} />
                  </Button>
                )}
                <DetailsDisclosure>
                  <DescriptorDetails
                    descriptor={descriptor}
                    sha256={entry.parsed.sha256}
                    image={entry.image}
                    note={entry.note}
                  />
                </DetailsDisclosure>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

export function ProcessorsStep({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const { draft, edit } = useDraft(wizard);
  const [notice, setNotice] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const entries = draft.processors ?? [];
  const selection = useSelectedItem("processors", entries.length);
  const published = useMemo(
    () => (wizard.base === undefined ? undefined : (JSON.parse(wizard.base) as Manifest)),
    [wizard.base],
  );
  // Keeps the registrations fresh for the panel below.
  const registered = useQuery({
    ...processorsQuery(wizard.project.id),
    enabled: wizard.published,
  });
  const kept = useQuery(keptDescriptorsQuery(wizard.project.id));
  // Each entry's descriptor, to check the labels its outputs write: the file chosen on this
  // device, else the active registration's.
  const descriptors = useMemo(() => {
    const known = new Map<string, ProcessorDescriptor>();
    for (const processor of registered.data ?? []) {
      if (processor.status === "active") known.set(processor.processor, descriptorOf(processor));
    }
    for (const file of [...(kept.data ?? [])].reverse()) known.set(file.entry, file.descriptor);
    return known;
  }, [registered.data, kept.data]);

  const add = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const parsed = await parseDescriptor(new Uint8Array(await file.arrayBuffer()));
    if (isProblem(parsed)) {
      setNotice(inputProblemText(intl, parsed));
      return;
    }
    addParsed(parsed);
  };

  /** An entry (and tasks for its outputs) from a descriptor file's or a catalog entry's bytes. */
  const addParsed = (parsed: ParsedDescriptor) => {
    const { descriptor } = parsed;
    let added = 0;
    let entryId: string | undefined;
    selection[1](entries.length);
    edit((d) => {
      const id = entryIdOf(
        descriptor,
        (d.processors ?? []).map((p) => p.id),
      );
      entryId = id;
      const entry = newEntry(descriptor, id, d.tasks) as DraftProcessor;
      const outputs = entry.outputs ?? [];
      for (const output of descriptor.outputs) {
        if (outputs.some((binding) => binding.output === output.id)) continue;
        // A series output (1.28.0) goes to a modality entry of the plugin it produces.
        if (output.kind === "series") {
          const entry = d.modalities.find((m) => m.plugin === output.modality);
          if (entry) outputs.push({ output: output.id, modality: entry.id });
          continue;
        }
        // Several fitting tasks: the first, which the admin can change. Else a task of its type,
        // given the labels the output writes: a processor proposes in the task readers
        // annotate (the owner, 6 Nov 2026). An interactive processor is a tool of tasks that
        // exist (spec §10) and gets none of its own; only one without any task of its type
        // makes a new one.
        const [first] = bindable(output, d.tasks);
        const [sameType] = d.tasks.filter(
          (t) => t.type === output.type && t.level === descriptor.inputs.level,
        );
        if (first) {
          outputs.push({ output: output.id, task: first.id });
        } else if (sameType) {
          addLabels(sameType, missingLabels(output, sameType));
          outputs.push({ output: output.id, task: sameType.id });
        } else if (
          entry.trigger !== "interactive" &&
          output.type !== undefined &&
          registry.annotationType(output.type)
        ) {
          const task = outputTask(d, descriptor, id, output, output.type);
          d.tasks.push(task);
          outputs.push({ output: output.id, task: task.id });
          added++;
        }
      }
      if (outputs.length > 0) entry.outputs = outputs;
      // Each input with an ID reads one task of its type (1.34.0): the first, which the admin
      // can change (for example to the task another processor's output writes), or a new one.
      const inputs = entry.inputs ?? [];
      for (const input of requiredInputs(descriptor)) {
        if (input.id === undefined || inputs.some((b) => b.input === input.id)) continue;
        const [first] = inputBindable(input, d.tasks);
        if (first) {
          inputs.push({ input: input.id, task: first.id });
        } else if (registry.annotationType(input.type)) {
          const task = outputTask(
            d,
            descriptor,
            id,
            { id: input.id },
            input.type,
            input.description ?? `${descriptor.name}: ${input.id}`,
          );
          d.tasks.push(task);
          inputs.push({ input: input.id, task: task.id });
          added++;
        }
      }
      if (inputs.length > 0) entry.inputs = inputs;
      d.processors = [...(d.processors ?? []), entry];
    });
    setNotice(intl.formatMessage(addedMessage, { name: descriptor.name, tasks: added }));
    // The register dialog offers this exact file once the manifest is published.
    if (entryId !== undefined) {
      void keepDescriptor(queryClient, wizard.project.id, entryId, parsed).catch(() => undefined);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <ReadOnly wizard={wizard}>
        <Section
          title={intl.formatMessage(messages.entriesTitle)}
          guide="wizard-processors"
          pointer="/processors"
          deep={false}
          help={<FormattedMessage {...messages.entriesText} />}
        >
          {entries.length === 0 ? (
            <EmptyState
              size="compact"
              title={<FormattedMessage {...messages.none} />}
              description={<FormattedMessage {...messages.noneNext} />}
              data-guide="processor-entries-empty"
            />
          ) : (
            <ItemList
              selection={selection}
              label={intl.formatMessage(messages.entriesTitle)}
              guide={(index) => `processor-row-${index}`}
              rows={entries.map((entry, index) => ({
                title: entry.id,
                summary: descriptors.get(entry.id)?.name,
                problems: problemsAt(wizard.shown, `/processors/${index}`).length,
              }))}
              detail={(index) => {
                const entry = entries[index];
                if (!entry) return null;
                return (
                  <EntryCard
                    key={`${index}-${entry.id}`}
                    wizard={wizard}
                    entry={entry}
                    index={index}
                    count={entries.length}
                    edit={edit}
                    draft={draft}
                    descriptor={descriptors.get(entry.id)}
                  />
                );
              }}
            />
          )}
          {notice && <Notice guide="wizard-processor-notice">{notice}</Notice>}
          <FileTrigger
            acceptedFileTypes={["application/json", ".json"]}
            onSelect={(files) => void add(files)}
          >
            <Button
              className="self-start"
              isDisabled={wizard.readOnly}
              data-guide="wizard-processor-add"
            >
              <FileUp aria-hidden />
              <FormattedMessage {...messages.add} />
            </Button>
          </FileTrigger>
        </Section>
        <CatalogSection
          readOnly={wizard.readOnly}
          entries={entries}
          onAdd={(offered) => addParsed(offered.parsed)}
        />
      </ReadOnly>
      {wizard.published ? (
        <ProcessorsPanel project={wizard.project} manifest={published} catalog={false} />
      ) : (
        <Notice>
          <FormattedMessage {...messages.unpublished} />
        </Notice>
      )}
    </div>
  );
}
