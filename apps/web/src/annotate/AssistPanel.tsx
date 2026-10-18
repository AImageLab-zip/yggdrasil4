/**
 * AI assist on a labelmap or polygon task (WP-86, spec §12): when an interactive processor is
 * bound to the task, the reader opens a session and clicks on a slice of the open series. Each
 * result is applied at once as the reader's own work, painted on their mask (labelmap) or added
 * as a polygon, one undoable change that autosaves; more clicks on the slice refine it in place,
 * and Undo (or mod+z) discards it. Shows where the session stands and how long the last result
 * took.
 */
import type { Name, Target, Task } from "@yggdrasil/specs";
import { Button, Select, SelectItem, ToggleButton } from "@yggdrasil/ui";
import { Sparkles, Undo2 } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { selectKey } from "../i18n/index.ts";
import { useAssist } from "./assist.ts";

const messages = defineMessages({
  toggle: { id: "assist.toggle", defaultMessage: "AI assist" },
  processor: { id: "assist.processor", defaultMessage: "Processor" },
  label: { id: "assist.label", defaultMessage: "Label" },
  grants: {
    id: "assist.grants",
    defaultMessage:
      "A session grants the processor the keys of this series only; each result is applied to your work at once, and Undo discards it.",
  },
  starting: { id: "assist.status.starting", defaultMessage: "Starting a session…" },
  waiting: {
    id: "assist.status.waiting",
    defaultMessage: "Waiting for the processor to take the session…",
  },
  loading: { id: "assist.status.loading", defaultMessage: "The processor is opening the series…" },
  ready: {
    id: "assist.status.ready",
    defaultMessage: "Click inside the object on a slice; Shift-click outside it.",
  },
  paused: {
    id: "assist.status.paused",
    defaultMessage: "The brush or a drawing tool has the clicks.",
  },
  resume: { id: "assist.resume", defaultMessage: "Click to prompt" },
  pending: { id: "assist.pending", defaultMessage: "Asking the processor…" },
  empty: { id: "assist.empty", defaultMessage: "The processor found nothing there." },
  undo: { id: "assist.undo", defaultMessage: "Undo" },
  stop: { id: "assist.stop", defaultMessage: "End session" },
  opening: { id: "assist.opening", defaultMessage: "Opening your mask to apply the result…" },
  locked: {
    id: "assist.locked",
    defaultMessage:
      "The result is not applied: this mask cannot change now (accepted, or a version conflict to settle). It is shown as a preview.",
  },
});
const endedMessage = defineMessage<{ key: string; reason: string }>({
  id: "assist.status.ended",
  defaultMessage:
    "The session ended ({key, select, idle {idle} cancelled {cancelled} signedOut {signed out} processorLeft {the processor left} leaseLost {the processor stopped} notAuthentic {a message did not verify} other {{reason}}}).",
});
const latencyMessage = defineMessage<{ ms: number }>({
  id: "assist.latency",
  defaultMessage: "Last result in {ms, number} ms",
});
const appliedMessage = defineMessage<{ slice: number }>({
  id: "assist.applied",
  defaultMessage: "Applied on slice {slice, number}; click again to refine.",
});
const errorMessage = defineMessage<{ message: string }>({
  id: "assist.error",
  defaultMessage: "The processor could not answer: {message}",
});

export interface AssistPanelProps {
  task: Task;
  target: Target;
  /** The task's labels, as the brush or the drawing tool lists them. */
  labels: readonly { readonly id: string; readonly name: Name; readonly color: string }[];
  canWrite: boolean;
  text: (name: Name) => string;
}

export function AssistPanel({ task, target, labels, canWrite, text }: AssistPanelProps) {
  const intl = useIntl();
  const assist = useAssist();
  const processors = assist?.processorsFor(task.id) ?? [];
  if (!assist || !canWrite || target.kind !== "series" || processors.length === 0) return null;
  const on = assist.on?.taskId === task.id ? assist.on : null;
  const first = processors[0];
  const firstLabel = labels[0];
  if (!first || !firstLabel) return null;
  const { status, proposal, result } = assist;

  let line: string | null = null;
  if (on && status) {
    if (status.kind === "starting") line = intl.formatMessage(messages.starting);
    else if (status.kind === "waiting") line = intl.formatMessage(messages.waiting);
    else if (status.kind === "loading") line = intl.formatMessage(messages.loading);
    else if (status.kind === "ended")
      line = intl.formatMessage(endedMessage, {
        key: selectKey(status.reason),
        reason: status.reason,
      });
    else if (!assist.clicking) line = intl.formatMessage(messages.paused);
    else if (assist.pending) line = intl.formatMessage(messages.pending);
    else line = intl.formatMessage(messages.ready);
  }

  return (
    <div className="flex flex-col gap-2 rounded-control border border-line p-2" data-guide="assist">
      <div className="flex flex-wrap items-end gap-2">
        <ToggleButton
          isSelected={on !== null && assist.clicking && status?.kind !== "ended"}
          onChange={(selected) => {
            if (!selected) {
              assist.stop();
            } else if (on && status?.kind !== "ended") {
              assist.resume();
            } else {
              assist.start({
                taskId: task.id,
                labelId: on?.labelId ?? firstLabel.id,
                processorId: on?.processorId ?? first.processor.id,
              });
            }
          }}
          className="gap-1.5 px-2 text-xs"
          data-guide="assist-toggle"
        >
          <Sparkles aria-hidden />
          <FormattedMessage {...messages.toggle} />
        </ToggleButton>
        {processors.length > 1 && !on && (
          <Select
            label={intl.formatMessage(messages.processor)}
            value={first.processor.id}
            onChange={(id) =>
              assist.start({ taskId: task.id, labelId: firstLabel.id, processorId: String(id) })
            }
            className="min-w-40"
          >
            {processors.map((p) => (
              <SelectItem key={p.processor.id} id={p.processor.id}>
                {p.descriptor.name}
              </SelectItem>
            ))}
          </Select>
        )}
        {on && labels.length > 1 && (
          <Select
            label={intl.formatMessage(messages.label)}
            value={on.labelId}
            onChange={(id) => assist.setLabel(String(id))}
            className="min-w-32"
            data-guide="assist-label"
          >
            {labels.map((label) => (
              <SelectItem key={label.id} id={label.id}>
                {text(label.name)}
              </SelectItem>
            ))}
          </Select>
        )}
        {on && (
          <Button variant="ghost" onPress={assist.stop} data-guide="assist-stop">
            <FormattedMessage {...messages.stop} />
          </Button>
        )}
      </div>
      {!on && (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.grants} />
        </p>
      )}
      {on && line && (
        <p role="status" className="text-xs" data-guide="assist-status" data-status={status?.kind}>
          {line}
        </p>
      )}
      {on && !assist.clicking && status?.kind === "ready" && (
        <Button onPress={assist.resume} className="self-start" data-guide="assist-resume">
          <FormattedMessage {...messages.resume} />
        </Button>
      )}
      {on && assist.error && (
        <p role="alert" className="text-xs text-error-fg" data-guide="assist-error">
          {intl.formatMessage(errorMessage, { message: assist.error })}
        </p>
      )}
      {on && proposal && result && (
        <div
          className="flex flex-wrap items-center gap-2"
          data-guide="assist-proposal"
          data-result={result}
        >
          <span
            role={result === "locked" ? "alert" : "status"}
            className={result === "locked" ? "text-xs text-error-fg" : "text-xs"}
          >
            {result === "empty"
              ? intl.formatMessage(messages.empty)
              : result === "opening"
                ? intl.formatMessage(messages.opening)
                : result === "locked"
                  ? intl.formatMessage(messages.locked)
                  : intl.formatMessage(appliedMessage, { slice: proposal.slice })}
          </span>
          {result === "applied" && (
            <Button variant="ghost" onPress={assist.undo} data-guide="assist-undo">
              <Undo2 aria-hidden />
              <FormattedMessage {...messages.undo} />
            </Button>
          )}
        </div>
      )}
      {on && assist.latency !== null && (
        <p className="text-xs text-fg-muted" data-guide="assist-latency">
          {intl.formatMessage(latencyMessage, { ms: assist.latency })}
        </p>
      )}
    </div>
  );
}
