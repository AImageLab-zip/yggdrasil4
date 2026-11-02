/**
 * Smart segment on a labelmap or polygon task (spec §12): the tool's toggle on polygon tasks
 * (labelmap tasks list it with the brush modes) and, while it is armed on the task, where the
 * session stands, the result shown with Accept (Enter) and Discard (Escape), and how long the last
 * result took. A processor that answers in 3D also offers its strokes (scribble, lasso) instead of
 * a box, and takes the last prompt back (Backspace).
 */
import type { Name, Target, Task } from "@yggdrasil/specs";
import { Button, Kbd, Select, SelectItem, ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { keyLabels } from "@yggdrasil/viewer-shell";
import { Check, Lasso, MousePointerClick, PenLine, Sparkles, Undo2, X } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { selectKey } from "../i18n/index.ts";
import { useAssist } from "./assist.ts";
import { SMART_SEGMENT_KEY } from "./keys.ts";

export const smartSegmentMessages = defineMessages({
  tool: { id: "smartSegment.tool", defaultMessage: "Smart segment (SAM)" },
});
const messages = defineMessages({
  processor: { id: "smartSegment.processor", defaultMessage: "Processor" },
  label: { id: "smartSegment.label", defaultMessage: "Label" },
  grants: {
    id: "smartSegment.grants",
    defaultMessage: "The processor gets the keys of this series only.",
  },
  starting: { id: "smartSegment.status.starting", defaultMessage: "Starting a session…" },
  waiting: {
    id: "smartSegment.status.waiting",
    defaultMessage: "Waiting for the processor to take the session…",
  },
  loading: {
    id: "smartSegment.status.loading",
    defaultMessage: "The processor is opening the series…",
  },
  ready: {
    id: "smartSegment.status.ready",
    defaultMessage: "Click inside the object on a slice; right-click outside it.",
  },
  readyBox: {
    id: "smartSegment.status.readyBox",
    defaultMessage:
      "Click inside the object on a slice, right-click outside it, or drag a box around it.",
  },
  readyVolume: {
    id: "smartSegment.status.readyVolume",
    defaultMessage:
      "Click inside the object on any slice, right-click outside it, or drag a box around it: each prompt refines it in 3D.",
  },
  readyStroke: {
    id: "smartSegment.status.readyStroke",
    defaultMessage:
      "Draw over the object, or around it with the lasso, on any slice; with the right button, over or around what is not the object.",
  },
  prompts: { id: "smartSegment.prompts", defaultMessage: "Prompts" },
  clicks: { id: "smartSegment.prompts.clicks", defaultMessage: "Clicks and box" },
  scribble: { id: "smartSegment.prompts.scribble", defaultMessage: "Scribble" },
  lasso: { id: "smartSegment.prompts.lasso", defaultMessage: "Lasso" },
  undo: { id: "smartSegment.undoPrompt", defaultMessage: "Take back the last prompt" },
  pending: { id: "smartSegment.pending", defaultMessage: "Asking the processor…" },
  empty: { id: "smartSegment.empty", defaultMessage: "The processor found nothing there." },
  accept: { id: "smartSegment.accept", defaultMessage: "Accept" },
  discard: { id: "smartSegment.discard", defaultMessage: "Discard" },
  opening: {
    id: "smartSegment.opening",
    defaultMessage: "Opening your mask to accept the result…",
  },
  locked: {
    id: "smartSegment.locked",
    defaultMessage:
      "Not accepted: this mask cannot change now (accepted, or a version conflict to settle).",
  },
});
const endedMessage = defineMessage<{ key: string; reason: string }>({
  id: "smartSegment.status.ended",
  defaultMessage:
    "The session ended ({key, select, idle {idle} cancelled {cancelled} signedOut {signed out} processorLeft {the processor left} leaseLost {the processor stopped} notAuthentic {a message did not verify} other {{reason}}}). A new prompt starts another.",
});
const latencyMessage = defineMessage<{ ms: number }>({
  id: "smartSegment.latency",
  defaultMessage: "Last result in {ms, number} ms",
});
const previewMessage = defineMessage<{ slice: number; label: string }>({
  id: "smartSegment.preview",
  defaultMessage:
    "Result on slice {slice, number}: Enter accepts it as {label}, Escape discards it. Click again to refine it.",
});
const volumePreviewMessage = defineMessage<{ voxels: number; label: string }>({
  id: "smartSegment.previewVolume",
  defaultMessage:
    "Result in 3D, {voxels, number} voxels on every slice: Enter accepts it as {label}, Escape discards it. Prompt again on any slice to refine it.",
});
const errorMessage = defineMessage<{ message: string }>({
  id: "smartSegment.error",
  defaultMessage: "The processor could not answer: {message}",
});

export interface SmartSegmentProps {
  task: Task;
  target: Target;
  /** The task's labels, as the brush or the drawing tool lists them. */
  labels: readonly { readonly id: string; readonly name: Name; readonly color: string }[];
  /** Polygon tasks show the tool's toggle here; labelmap tasks list it with the brush modes. */
  kind: "labelmap" | "polygon";
  canWrite: boolean;
  text: (name: Name) => string;
}

export function SmartSegment({ task, target, labels, kind, canWrite, text }: SmartSegmentProps) {
  const intl = useIntl();
  const assist = useAssist();
  const processors = assist?.processorsFor(task.id) ?? [];
  if (!assist || !canWrite || target.kind !== "series" || !assist.offers(task.id)) return null;
  const on = assist.on?.taskId === task.id ? assist.on : null;
  if (kind === "labelmap" && !on) return null;
  const { status, proposal, result } = assist;
  const chosen = processors.find((p) => p.processor.id === on?.processorId);
  const boxes = chosen?.descriptor.interaction?.prompts?.includes("box") ?? false;
  const label = labels.find(({ id }) => id === on?.labelId);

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
    else if (assist.pending) line = intl.formatMessage(messages.pending);
    else if (assist.volume)
      line = intl.formatMessage(assist.stroke ? messages.readyStroke : messages.readyVolume);
    else line = intl.formatMessage(boxes ? messages.readyBox : messages.ready);
  }

  return (
    <div className="flex flex-col gap-2" data-guide="smart-segment">
      {kind === "polygon" && (
        <ToggleButton
          isSelected={on !== null}
          onChange={(selected) => (selected ? assist.arm(task.id) : assist.disarm())}
          className="gap-1.5 self-start px-2 text-xs"
          data-guide="smart-segment-toggle"
        >
          <Sparkles aria-hidden />
          <FormattedMessage {...smartSegmentMessages.tool} />
          <Kbd aria-hidden>{SMART_SEGMENT_KEY.toUpperCase()}</Kbd>
        </ToggleButton>
      )}
      {on && (
        <div
          className="flex flex-col gap-2 rounded-control border border-line p-2"
          data-guide="smart-segment-panel"
        >
          {(processors.length > 1 || (kind === "polygon" && labels.length > 1)) && (
            <div className="flex flex-wrap items-end gap-2">
              {processors.length > 1 && (
                <Select
                  label={intl.formatMessage(messages.processor)}
                  value={on.processorId}
                  onChange={(id) => assist.arm(task.id, on.labelId, String(id))}
                  className="min-w-40"
                  data-guide="smart-segment-processor"
                >
                  {processors.map((p) => (
                    <SelectItem key={p.processor.id} id={p.processor.id}>
                      {p.descriptor.name}
                    </SelectItem>
                  ))}
                </Select>
              )}
              {kind === "polygon" && labels.length > 1 && (
                <Select
                  label={intl.formatMessage(messages.label)}
                  value={on.labelId}
                  onChange={(id) => assist.setLabel(String(id))}
                  className="min-w-32"
                  data-guide="smart-segment-label"
                >
                  {labels.map((item) => (
                    <SelectItem key={item.id} id={item.id}>
                      {text(item.name)}
                    </SelectItem>
                  ))}
                </Select>
              )}
            </div>
          )}
          {assist.volume && assist.strokes.length > 0 && (
            <ToggleButtonGroup
              label={intl.formatMessage(messages.prompts)}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[assist.stroke ?? "clicks"]}
              onSelectionChange={(keys) => {
                const [key] = [...keys];
                assist.setStroke(key === "scribble" || key === "lasso" ? key : null);
              }}
              data-guide="smart-segment-prompts"
            >
              <ToggleButton id="clicks" className="gap-1.5 px-2 text-xs">
                <MousePointerClick aria-hidden />
                <FormattedMessage {...messages.clicks} />
              </ToggleButton>
              {assist.strokes.includes("scribble") && (
                <ToggleButton id="scribble" className="gap-1.5 px-2 text-xs">
                  <PenLine aria-hidden />
                  <FormattedMessage {...messages.scribble} />
                </ToggleButton>
              )}
              {assist.strokes.includes("lasso") && (
                <ToggleButton id="lasso" className="gap-1.5 px-2 text-xs">
                  <Lasso aria-hidden />
                  <FormattedMessage {...messages.lasso} />
                </ToggleButton>
              )}
            </ToggleButtonGroup>
          )}
          {line && (
            <p
              role="status"
              className="text-xs"
              data-guide="smart-segment-status"
              data-status={status?.kind}
            >
              {line}
            </p>
          )}
          {assist.error && (
            <p role="alert" className="text-xs text-error-fg" data-guide="smart-segment-error">
              {intl.formatMessage(errorMessage, { message: assist.error })}
            </p>
          )}
          {proposal && result && (
            <div
              className="flex flex-wrap items-center gap-2"
              data-guide="smart-segment-result"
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
                      : proposal.voxels !== undefined
                        ? intl.formatMessage(volumePreviewMessage, {
                            voxels: proposal.voxels,
                            label: label ? text(label.name) : "",
                          })
                        : intl.formatMessage(previewMessage, {
                            slice: proposal.slice,
                            label: label ? text(label.name) : "",
                          })}
              </span>
              {result === "preview" && (
                <Button
                  variant="primary"
                  onPress={() => assist.accept()}
                  data-guide="smart-segment-accept"
                >
                  <Check aria-hidden />
                  <FormattedMessage {...messages.accept} />
                  <Kbd aria-hidden>{keyLabels(intl, "enter", false).join("")}</Kbd>
                </Button>
              )}
            </div>
          )}
          {(assist.prompting || assist.canUndo) && (
            <div className="flex flex-wrap gap-2">
              {assist.canUndo && (
                <Button
                  variant="ghost"
                  onPress={() => assist.undo()}
                  data-guide="smart-segment-undo"
                >
                  <Undo2 aria-hidden />
                  <FormattedMessage {...messages.undo} />
                  <Kbd aria-hidden>{keyLabels(intl, "backspace", false).join("")}</Kbd>
                </Button>
              )}
              {assist.prompting && (
                <Button variant="ghost" onPress={assist.discard} data-guide="smart-segment-discard">
                  <X aria-hidden />
                  <FormattedMessage {...messages.discard} />
                  <Kbd aria-hidden>{keyLabels(intl, "escape", false).join("")}</Kbd>
                </Button>
              )}
            </div>
          )}
          {assist.latency !== null && (
            <p className="text-xs text-fg-muted" data-guide="smart-segment-latency">
              {intl.formatMessage(latencyMessage, { ms: assist.latency })}
            </p>
          )}
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.grants} />
          </p>
        </div>
      )}
    </div>
  );
}
