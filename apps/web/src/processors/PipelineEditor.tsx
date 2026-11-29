/**
 * The pipeline editor's parts (owner decision of 29 November 2026): adding a processor the
 * installation offers, the selected step's few settings (when it runs, where it writes, how its
 * labels map, its settings) and the bar that applies or discards the draft. Little text on
 * screen: what a processor does is its name, its modalities and its labels; the technical parts
 * (access, descriptor, tokens) are superadmins'.
 */
import type { Manifest, PipelineStep, ProcessorDescriptor } from "@yggdrasil/specs";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Modal,
  Select,
  SelectItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@yggdrasil/ui";
import { ArrowRight, Plus, Puzzle, Trash2 } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { parameterForm } from "./parameters.ts";
import {
  guessMapping,
  inputLabels,
  type LabelRef,
  type Offer,
  outputLabels,
  taskLabels,
  writableTasks,
} from "./pipelineDraft.ts";
import { modalityLabel, type Naming, taskLabel } from "./pipelineText.ts";

const messages = defineMessages({
  add: { id: "pipelineEditor.add", defaultMessage: "Add processor" },
  addTitle: { id: "pipelineEditor.addTitle", defaultMessage: "Add a processor" },
  search: { id: "pipelineEditor.search", defaultMessage: "Search" },
  all: { id: "pipelineEditor.all", defaultMessage: "All" },
  modality: { id: "pipelineEditor.modality", defaultMessage: "Modality" },
  none: { id: "pipelineEditor.none", defaultMessage: "Nothing fits this project's data yet." },
  needsTask: { id: "pipelineEditor.needsTask", defaultMessage: "Needs a task in setup" },
  addThis: { id: "pipelineEditor.addThis", defaultMessage: "Add" },
  when: { id: "pipelineEditor.when", defaultMessage: "When" },
  onUpload: { id: "pipelineEditor.onUpload", defaultMessage: "On upload" },
  manual: { id: "pipelineEditor.manual", defaultMessage: "Manually" },
  interactive: { id: "pipelineEditor.interactive", defaultMessage: "In the workspace" },
  writesInto: { id: "pipelineEditor.writesInto", defaultMessage: "Writes into" },
  reads: { id: "pipelineEditor.reads", defaultMessage: "Reads" },
  labels: { id: "pipelineEditor.labels", defaultMessage: "Labels" },
  ignore: { id: "pipelineEditor.ignore", defaultMessage: "Ignore" },
  settings: { id: "pipelineEditor.settings", defaultMessage: "Settings" },
  remove: { id: "pipelineEditor.remove", defaultMessage: "Remove" },
  apply: { id: "pipelineEditor.apply", defaultMessage: "Apply changes" },
  discard: { id: "pipelineEditor.discard", defaultMessage: "Discard" },
  unsaved: { id: "pipelineEditor.unsaved", defaultMessage: "Unsaved changes" },
});

const outputsMessage = defineMessage<{ count: number }>({
  id: "pipelineEditor.outputLabels",
  defaultMessage: "{count, plural, one {# label} other {# labels}}",
});

/** The dialog that lists what the installation offers, by modality, to add one. */
export function AddProcessorDialog({
  offers,
  manifest,
  naming,
  onAdd,
  onClose,
}: {
  offers: readonly Offer[];
  manifest: Manifest | undefined;
  naming: Naming;
  onAdd: (offer: Offer) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const [modality, setModality] = useState<string>("all");
  const modalities = manifest?.modalities ?? [];
  const shown = offers.filter(({ offer }) => {
    const descriptor = offer.parsed.descriptor;
    const plugin = modalities.find((m) => m.id === modality)?.plugin;
    if (plugin && !descriptor.inputs.modalities.includes(plugin)) return false;
    const text = `${descriptor.name} ${descriptor.description ?? ""}`.toLowerCase();
    return text.includes(query.trim().toLowerCase());
  });
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && onClose()}>
      <Dialog title={intl.formatMessage(messages.addTitle)} className="max-w-2xl">
        <div className="flex flex-col gap-3" data-guide="pipeline-add-dialog">
          <div className="flex flex-wrap items-end gap-2">
            <TextField
              label={intl.formatMessage(messages.search)}
              hideLabel
              placeholder={intl.formatMessage(messages.search)}
              value={query}
              onChange={setQuery}
              className="min-w-40 flex-1"
              data-guide="pipeline-add-search"
            />
            {modalities.length > 1 && (
              <ToggleButtonGroup
                label={intl.formatMessage(messages.modality)}
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[modality]}
                onSelectionChange={(keys) => {
                  const [key] = [...keys];
                  if (typeof key === "string") setModality(key);
                }}
                data-guide="pipeline-add-modalities"
              >
                <ToggleButton id="all">{intl.formatMessage(messages.all)}</ToggleButton>
                {modalities.map((m) => (
                  <ToggleButton key={m.id} id={m.id}>
                    {modalityLabel(naming, m.id)}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            )}
          </div>
          {shown.length === 0 ? (
            <EmptyState icon={Puzzle} title={intl.formatMessage(messages.none)} />
          ) : (
            <ul className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
              {shown.map((item) => (
                <OfferCard
                  key={item.offer.id}
                  item={item}
                  manifest={manifest}
                  naming={naming}
                  onAdd={() => onAdd(item)}
                />
              ))}
            </ul>
          )}
        </div>
      </Dialog>
    </Modal>
  );
}

function OfferCard({
  item,
  manifest,
  naming,
  onAdd,
}: {
  item: Offer;
  manifest: Manifest | undefined;
  naming: Naming;
  onAdd: () => void;
}) {
  const intl = useIntl();
  const descriptor = item.offer.parsed.descriptor;
  const reads = (manifest?.modalities ?? [])
    .filter((m) => descriptor.inputs.modalities.includes(m.plugin))
    .map((m) => modalityLabel(naming, m.id));
  const writes = descriptor.outputs.map((output) =>
    "labels" in output && output.labels
      ? intl.formatMessage(outputsMessage, { count: output.labels.length })
      : output.kind === "series"
        ? output.modality
        : (output.type ?? output.id),
  );
  return (
    <li
      className="flex items-center gap-3 rounded-panel border border-line bg-surface px-3 py-2"
      data-guide="pipeline-offer"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">
          {descriptor.name}{" "}
          <span className="text-xs font-normal text-fg-muted">{descriptor.version}</span>
        </span>
        {descriptor.description && (
          <span className="line-clamp-1 text-xs text-fg-muted" title={descriptor.description}>
            {descriptor.description}
          </span>
        )}
        <span className="flex flex-wrap items-center gap-1 text-xs">
          {reads.map((name) => (
            <Badge key={name}>{name}</Badge>
          ))}
          <ArrowRight aria-hidden className="size-3 text-fg-muted rtl:-scale-x-100" />
          {writes.map((text) => (
            <Badge key={text} tone="info">
              {text}
            </Badge>
          ))}
        </span>
      </div>
      {item.needsTask.length > 0 ? (
        <span className="text-xs text-fg-muted">{intl.formatMessage(messages.needsTask)}</span>
      ) : (
        <Button variant="secondary" onPress={onAdd} data-guide="pipeline-offer-add">
          <Plus aria-hidden />
          <FormattedMessage {...messages.addThis} />
        </Button>
      )}
    </li>
  );
}

/** The add button the pipeline's toolbar and empty state show to admins. */
export function AddProcessorButton({ onPress }: { onPress: () => void }) {
  return (
    <Button variant="primary" onPress={onPress} data-guide="pipeline-add">
      <Plus aria-hidden />
      <FormattedMessage {...messages.add} />
    </Button>
  );
}

/** The bar that applies or discards a draft. */
export function DraftBar({
  pending,
  error,
  onApply,
  onDiscard,
}: {
  pending: boolean;
  error: string | null;
  onApply: () => void;
  onDiscard: () => void;
}) {
  const intl = useIntl();
  return (
    <section
      className="flex flex-wrap items-center gap-2 rounded-panel border border-ash-600 bg-surface px-3 py-2"
      aria-live="polite"
      aria-label={intl.formatMessage(messages.unsaved)}
      data-guide="pipeline-draft"
    >
      <span className="min-w-0 flex-1 text-sm font-medium">
        <FormattedMessage {...messages.unsaved} />
      </span>
      {error && (
        <span role="alert" className="text-xs text-error-fg">
          {error}
        </span>
      )}
      <Button variant="ghost" onPress={onDiscard} isDisabled={pending}>
        <FormattedMessage {...messages.discard} />
      </Button>
      <Button variant="primary" onPress={onApply} isPending={pending} data-guide="pipeline-apply">
        <FormattedMessage {...messages.apply} />
      </Button>
    </section>
  );
}

/** One label mapping: each label on the left → a label on the right, or ignored. */
function LabelMapping({
  from,
  to,
  mapping,
  onChange,
  guide,
}: {
  from: readonly LabelRef[];
  to: readonly LabelRef[];
  mapping: Readonly<Record<string, string | null>> | undefined;
  onChange: (next: Record<string, string | null> | undefined) => void;
  guide: string;
}) {
  const intl = useIntl();
  const IGNORE = "\u0000ignore";
  const targetOf = (id: string) => {
    if (mapping && id in mapping) return mapping[id] ?? IGNORE;
    return to.some((t) => t.id === id) ? id : IGNORE;
  };
  const set = (id: string, value: string) => {
    const next: Record<string, string | null> = { ...(mapping ?? {}) };
    const target = value === IGNORE ? null : value;
    if (target === id) delete next[id];
    else next[id] = target;
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  return (
    <ul className="flex flex-col gap-1" data-guide={guide}>
      {from.map((label) => (
        <li
          key={label.id}
          className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2"
        >
          <span className="truncate text-sm" title={label.name}>
            {label.name}
          </span>
          <ArrowRight aria-hidden className="size-3.5 text-fg-muted rtl:-scale-x-100" />
          <Select
            label={label.name}
            hideLabel
            value={targetOf(label.id)}
            onChange={(key) => typeof key === "string" && set(label.id, key)}
          >
            {[
              <SelectItem key={IGNORE} id={IGNORE}>
                {intl.formatMessage(messages.ignore)}
              </SelectItem>,
              ...to.map((target) => (
                <SelectItem key={target.id} id={target.id}>
                  {target.name}
                </SelectItem>
              )),
            ]}
          </Select>
        </li>
      ))}
    </ul>
  );
}

/** The selected step's settings, editable by admins: when, where, labels, settings. */
export function StepPanel({
  step,
  descriptor,
  manifest,
  naming,
  editable,
  onChange,
  onRemove,
}: {
  step: PipelineStep;
  descriptor: ProcessorDescriptor | undefined;
  manifest: Manifest | undefined;
  naming: Naming;
  editable: boolean;
  onChange: (step: PipelineStep) => void;
  onRemove: () => void;
}) {
  const intl = useIntl();
  const triggers = descriptor?.triggers ?? [step.trigger];
  const taskName = (id: string) => taskLabel(naming, id);
  const setOutput = (
    index: number,
    change: Partial<NonNullable<PipelineStep["outputs"]>[number]>,
  ) => {
    const outputs = [...(step.outputs ?? [])];
    const current = outputs[index];
    if (!current) return;
    outputs[index] = { ...current, ...change };
    onChange({ ...step, outputs: outputs as NonNullable<PipelineStep["outputs"]> });
  };
  const setInput = (
    index: number,
    change: Partial<NonNullable<PipelineStep["inputs"]>[number]>,
  ) => {
    const inputs = [...(step.inputs ?? [])];
    const current = inputs[index];
    if (!current) return;
    inputs[index] = { ...current, ...change };
    onChange({ ...step, inputs: inputs as NonNullable<PipelineStep["inputs"]> });
  };
  const form = descriptor ? parameterForm(descriptor.parameters) : undefined;
  const defaults = form?.kind === "form" ? form.fields.filter((f) => f.default !== undefined) : [];
  return (
    <div className="flex flex-col gap-3" data-guide="pipeline-step">
      <Select
        label={intl.formatMessage(messages.when)}
        value={step.trigger}
        isDisabled={!editable || triggers.length < 2}
        onChange={(key) =>
          (key === "on-upload" || key === "manual" || key === "interactive") &&
          onChange({ ...step, trigger: key })
        }
        data-guide="pipeline-step-when"
      >
        {triggers.map((trigger) => (
          <SelectItem key={trigger} id={trigger}>
            {intl.formatMessage(
              trigger === "on-upload"
                ? messages.onUpload
                : trigger === "manual"
                  ? messages.manual
                  : messages.interactive,
            )}
          </SelectItem>
        ))}
      </Select>
      {(step.inputs ?? []).map((binding, index) => {
        const from = taskLabels(manifest, binding.task);
        const to = descriptor ? inputLabels(descriptor, binding.input) : [];
        return (
          <div key={binding.input} className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-fg-muted uppercase">
              <FormattedMessage {...messages.reads} />
            </span>
            <span className="text-sm">{taskName(binding.task)}</span>
            {editable && to.length > 0 && (
              <LabelMapping
                from={from}
                to={to}
                mapping={binding.labels as Record<string, string> | undefined}
                guide="pipeline-step-input-labels"
                onChange={(labels) => {
                  const { labels: _, ...rest } = binding;
                  setInput(
                    index,
                    labels ? { ...rest, labels: labels as Record<string, string> } : rest,
                  );
                }}
              />
            )}
          </div>
        );
      })}
      {(step.outputs ?? []).map((binding, index) => {
        if (binding.task === undefined) {
          return (
            <div key={binding.output} className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-fg-muted uppercase">
                <FormattedMessage {...messages.writesInto} />
              </span>
              <span className="text-sm">{modalityLabel(naming, binding.modality ?? "")}</span>
            </div>
          );
        }
        const tasks = descriptor ? writableTasks(descriptor, binding.output, manifest) : [];
        const from = descriptor ? outputLabels(descriptor, binding.output) : [];
        const to = taskLabels(manifest, binding.task);
        return (
          <div key={binding.output} className="flex flex-col gap-1.5">
            <Select
              label={intl.formatMessage(messages.writesInto)}
              value={binding.task}
              isDisabled={!editable || tasks.length < 2}
              onChange={(key) => {
                if (typeof key !== "string" || key === binding.task) return;
                const labels = guessMapping(from, taskLabels(manifest, key));
                const { labels: _, ...rest } = binding;
                setOutput(
                  index,
                  (labels ? { ...rest, task: key, labels } : { ...rest, task: key }) as never,
                );
              }}
              data-guide="pipeline-step-writes"
            >
              {(tasks.length > 0 ? tasks : [{ id: binding.task }]).map((task) => (
                <SelectItem key={task.id} id={task.id}>
                  {taskName(task.id)}
                </SelectItem>
              ))}
            </Select>
            {from.length > 0 && (
              <details open={!!binding.labels} className="flex flex-col gap-1.5">
                <summary className="cursor-default text-xs font-semibold text-fg-muted uppercase">
                  <FormattedMessage {...messages.labels} />
                </summary>
                <LabelMapping
                  from={from}
                  to={to}
                  mapping={binding.labels as Record<string, string | null> | undefined}
                  guide="pipeline-step-labels"
                  onChange={(labels) => {
                    if (!editable) return;
                    const { labels: _, ...rest } = binding;
                    setOutput(index, (labels ? { ...rest, labels } : rest) as never);
                  }}
                />
              </details>
            )}
          </div>
        );
      })}
      {defaults.length > 0 && (
        <details className="flex flex-col gap-1">
          <summary className="cursor-default text-xs font-semibold text-fg-muted uppercase">
            <FormattedMessage {...messages.settings} />
          </summary>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
            {defaults.map((field) => (
              <div key={field.key} className="contents">
                <dt className="text-fg-muted">{field.label}</dt>
                <dd className="truncate">{String(field.default)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {editable && (
        <div>
          <Button variant="ghost" onPress={onRemove} data-guide="pipeline-step-remove">
            <Trash2 aria-hidden />
            <FormattedMessage {...messages.remove} />
          </Button>
        </div>
      )}
    </div>
  );
}

export { messages as editorMessages };
