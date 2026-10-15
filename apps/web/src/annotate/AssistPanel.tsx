/**
 * AI assist on a labelmap or polygon task (WP-86, spec §12): when an interactive processor is
 * bound to the task, the reader opens a session, clicks on a slice of the open series and keeps
 * or discards each mask it proposes. Kept masks are the reader's own work: painted on their mask
 * (labelmap) or added as a polygon, undoable and autosaved. Shows where the session stands and
 * how long the last result took.
 */
import type { Name, Target, Task } from "@yggdrasil/specs";
import { Button, Select, SelectItem, ToggleButton } from "@yggdrasil/ui";
import { Check, Sparkles, X } from "lucide-react";
import { useState } from "react";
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
      "A session grants the processor the keys of this series only; what it returns is a proposal.",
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
  keep: { id: "assist.keep", defaultMessage: "Keep" },
  discard: { id: "assist.discard", defaultMessage: "Discard" },
  stop: { id: "assist.stop", defaultMessage: "End session" },
  notKept: {
    id: "assist.notKept",
    defaultMessage: "The proposal cannot be kept now: open the mask for editing first.",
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
const proposalMessage = defineMessage<{ slice: number }>({
  id: "assist.proposal",
  defaultMessage: "Proposal on slice {slice, number}",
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
  const [notKept, setNotKept] = useState(false);
  const processors = assist?.processorsFor(task.id) ?? [];
  if (!assist || !canWrite || target.kind !== "series" || processors.length === 0) return null;
  const on = assist.on?.taskId === task.id ? assist.on : null;
  const first = processors[0];
  const firstLabel = labels[0];
  if (!first || !firstLabel) return null;
  const { status, proposal } = assist;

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
  const empty = proposal !== null && !proposal.mask.some((value) => value !== 0);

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
      {on && proposal && (
        <div className="flex flex-wrap items-center gap-2" data-guide="assist-proposal">
          <span className="text-xs">
            {empty
              ? intl.formatMessage(messages.empty)
              : intl.formatMessage(proposalMessage, { slice: proposal.slice })}
          </span>
          {!empty && (
            <Button
              variant="primary"
              onPress={() => setNotKept(!assist.keep())}
              data-guide="assist-keep"
            >
              <Check aria-hidden />
              <FormattedMessage {...messages.keep} />
            </Button>
          )}
          <Button
            onPress={() => {
              setNotKept(false);
              assist.discard();
            }}
            data-guide="assist-discard"
          >
            <X aria-hidden />
            <FormattedMessage {...messages.discard} />
          </Button>
        </div>
      )}
      {on && proposal && notKept && (
        <p role="alert" className="text-xs text-error-fg" data-guide="assist-not-kept">
          <FormattedMessage {...messages.notKept} />
        </p>
      )}
      {on && assist.latency !== null && (
        <p className="text-xs text-fg-muted" data-guide="assist-latency">
          {intl.formatMessage(latencyMessage, { ms: assist.latency })}
        </p>
      )}
    </div>
  );
}
