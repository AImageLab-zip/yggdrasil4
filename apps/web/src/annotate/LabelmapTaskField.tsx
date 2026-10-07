/**
 * A labelmap task in the task panel (spec §6, §12): its labels arm the brush (digits pick them,
 * B arms the task), the brush's mode, its diameter in millimetres and the threshold range, slice
 * interpolation, and how far the reader's mask is saved. Processor proposals for the target can
 * be shown in the viewer and taken as the start of the reader's own mask. The mask itself is
 * painted in the volume viewer.
 */
import type { Name, Task } from "@yggdrasil/specs";
import { Badge, Button, Kbd, NumberField, ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { useState } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import type { OpenedAnnotation } from "./api.ts";
import { MODE_KEYS } from "./keys.ts";
import { BRUSH_SIZES, type LabelmapTask, type WorkspaceLabelmaps } from "./labelmaps.ts";
import { type AnnotationSession, editable, type SlotState } from "./session.ts";
import { statusMessages, statusTones } from "./status.ts";

const messages = defineMessages({
  hint: {
    id: "labelmap.hint",
    defaultMessage: "Pick a label, then paint on the volume. Pick it again to put the brush down.",
  },
  missing: { id: "labelmap.missing", defaultMessage: "Paint the mask first." },
  mode: { id: "labelmap.mode", defaultMessage: "Brush" },
  brush: { id: "labelmap.mode.brush", defaultMessage: "Paint" },
  threshold: { id: "labelmap.mode.threshold", defaultMessage: "Threshold" },
  eraser: { id: "labelmap.mode.eraser", defaultMessage: "Erase" },
  size: { id: "labelmap.size", defaultMessage: "Brush diameter" },
  from: { id: "labelmap.from", defaultMessage: "From value" },
  to: { id: "labelmap.to", defaultMessage: "To value" },
  thresholdHelp: {
    id: "labelmap.thresholdHelp",
    defaultMessage: "Paints only where the image's value lies in this range.",
  },
  interpolate: { id: "labelmap.interpolate", defaultMessage: "Interpolate slices" },
  nothingToInterpolate: {
    id: "labelmap.nothingToInterpolate",
    defaultMessage: "Paint the label on two slices with a gap between them first.",
  },
  interpolated: { id: "labelmap.interpolated", defaultMessage: "Slices interpolated." },
  openVolume: {
    id: "labelmap.openVolume",
    defaultMessage: "Open this series in a volume layout to paint its mask.",
  },
  notVolume: {
    id: "labelmap.notVolume",
    defaultMessage: "This series is not one regular volume, so it cannot be segmented.",
  },
  imagesUnsupported: {
    id: "labelmap.imagesUnsupported",
    defaultMessage: "Masks on single images are not supported in this version.",
  },
  none: { id: "labelmap.none", defaultMessage: "No mask yet." },
  saving: { id: "labelmap.saving", defaultMessage: "Saving the mask…" },
  unsaved: { id: "labelmap.unsaved", defaultMessage: "Mask not saved yet." },
  kept: { id: "labelmap.kept", defaultMessage: "Mask kept on this device, not saved yet." },
  saved: { id: "labelmap.saved", defaultMessage: "Mask saved." },
  proposals: { id: "labelmap.proposals", defaultMessage: "Proposals" },
  show: { id: "labelmap.show", defaultMessage: "Show" },
  edit: { id: "labelmap.edit", defaultMessage: "Start from this" },
  changed: {
    id: "labelmap.conflict.changed",
    defaultMessage: "This mask was changed in another tab or on another device.",
  },
  accepted: {
    id: "labelmap.conflict.accepted",
    defaultMessage: "A reviewer accepted this mask, so it can no longer change.",
  },
  deleted: {
    id: "labelmap.conflict.deleted",
    defaultMessage: "This mask was deleted in another tab or on another device.",
  },
  keepMine: { id: "labelmap.keepMine", defaultMessage: "Keep mine" },
  useSaved: { id: "labelmap.useSaved", defaultMessage: "Use the saved one" },
});
const saveFailed = defineMessage<{ code: string }>({
  id: "labelmap.saveFailed",
  defaultMessage: "The mask is not saved ({code}). Retrying.",
});
const unreadable = defineMessage<{ code: string }>({
  id: "labelmap.unreadable",
  defaultMessage: "The saved mask cannot be read ({code}).",
});
const unverifiable = defineMessage({
  id: "labelmap.proposalUnverifiable",
  defaultMessage: "This proposal cannot be decrypted or verified as its processor's.",
});
const processorName = defineMessage<{ id: string; version: string }>({
  id: "labelmap.processor",
  defaultMessage: "Processor {id} {version}",
});
const showProposal = defineMessage<{ name: string }>({
  id: "labelmap.showProposal",
  defaultMessage: "Show the proposal of {name}",
});

/** Number keys reach ten labels: 1–9, then 0. */
const digit = (index: number) => (index < 9 ? String(index + 1) : index === 9 ? "0" : undefined);

export interface LabelmapTaskFieldProps {
  task: Task;
  entry: LabelmapTask;
  /** The reader's slot of the task on the section's target. */
  slotKey: string;
  state: SlotState | undefined;
  labelmaps: WorkspaceLabelmaps;
  session: AnnotationSession;
  canWrite: boolean;
  required: boolean;
  /** Says why the task is not answered, once the reader tried to submit. */
  missing: boolean;
  /** Digits pick this task's labels. */
  active: boolean;
  /** Processor proposals of the task on the target. */
  proposals: readonly OpenedAnnotation[];
  text: (name: Name) => string;
}

export function LabelmapTaskField({
  task,
  entry,
  slotKey,
  state,
  labelmaps,
  session,
  canWrite,
  required,
  missing,
  active,
  proposals,
  text,
}: LabelmapTaskFieldProps) {
  const intl = useIntl();
  const [note, setNote] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const armed = labelmaps.tool?.taskId === task.id ? labelmaps.tool.labelId : null;
  const { brush, geometry, store } = labelmaps;
  const working = store.state(slotKey);
  const loadError = store.loadError(slotKey);
  const status = state?.server?.status;
  const onSeries = task.level === "series";
  const canPaint = canWrite && onSeries && geometry !== undefined && geometry !== null;
  const writable = canPaint && state !== undefined && editable(state);

  let place: string | null = null;
  if (!onSeries) place = intl.formatMessage(messages.imagesUnsupported);
  else if (geometry === undefined) place = intl.formatMessage(messages.openVolume);
  else if (geometry === null) place = intl.formatMessage(messages.notVolume);

  let saveState: string | null = null;
  // A save waiting for its slot (a conflict to settle) is not a failure.
  const waiting = working?.error === "not-editable" || working?.error === "no-slot";
  if (working?.error && !waiting)
    saveState = intl.formatMessage(saveFailed, { code: working.error });
  else if (working?.saving) saveState = intl.formatMessage(messages.saving);
  else if (working?.dirty)
    saveState = intl.formatMessage(working.local ? messages.kept : messages.unsaved);
  else if (state?.value !== undefined && state.server)
    saveState = intl.formatMessage(messages.saved);

  const range = brush.range;
  const fromNumber = (value: number) => (Number.isFinite(value) ? value : undefined);

  return (
    <div
      className="flex flex-col gap-2"
      data-guide="labelmap-task"
      // The reader's working copy: held (painting can start), not readable, or still loading.
      data-mask={working ? "ready" : loadError ? "error" : "loading"}
    >
      <ToggleButtonGroup
        label={text(task.name)}
        isRequired={required}
        description={writable ? intl.formatMessage(messages.hint) : undefined}
        errorMessage={missing ? intl.formatMessage(messages.missing) : undefined}
        selectionMode="single"
        selectedKeys={armed ? [armed] : []}
        isDisabled={!writable}
        onSelectionChange={(keys) => {
          const [key] = [...keys];
          if (key === undefined) labelmaps.disarm();
          else labelmaps.arm(task.id, String(key));
        }}
        data-guide="labelmap-labels"
      >
        {entry.labels.map((label, index) => (
          <ToggleButton
            key={label.id}
            id={label.id}
            className="gap-1.5 px-2 text-xs"
            data-guide={`labelmap-label-${label.id}`}
          >
            <span
              aria-hidden
              className="inline-block size-2.5 rounded-full"
              style={{ backgroundColor: label.color }}
            />
            {text(label.name)}
            {active && digit(index) && (
              <Kbd aria-hidden className="ms-1">
                {digit(index)}
              </Kbd>
            )}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {place && (
        <p className="text-xs text-fg-muted" data-guide="labelmap-unavailable">
          {place}
        </p>
      )}
      {writable && (
        <div className="flex flex-col gap-2 rounded-control border border-line p-2">
          <ToggleButtonGroup
            label={intl.formatMessage(messages.mode)}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[brush.mode]}
            onSelectionChange={(keys) => {
              const [key] = [...keys];
              if (key === "brush" || key === "threshold" || key === "eraser") {
                labelmaps.setBrush({ mode: key });
              }
            }}
            data-guide="labelmap-mode"
          >
            {(["brush", "threshold", "eraser"] as const).map((mode) => (
              <ToggleButton
                key={mode}
                id={mode}
                className="gap-1.5 px-2 text-xs"
                data-guide={`labelmap-mode-${mode}`}
              >
                {intl.formatMessage(messages[mode])}
                <Kbd aria-hidden>{MODE_KEYS[mode].toUpperCase()}</Kbd>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <NumberField
            label={intl.formatMessage(messages.size)}
            unit="mm"
            minValue={BRUSH_SIZES.min}
            maxValue={BRUSH_SIZES.max}
            step={1}
            value={brush.size}
            onChange={(value) => {
              if (Number.isFinite(value)) labelmaps.setBrush({ size: value });
            }}
            description="[ ]"
            data-guide="labelmap-size"
          />
          {brush.mode === "threshold" && (
            <div className="grid grid-cols-2 gap-2" data-guide="labelmap-range">
              <NumberField
                label={intl.formatMessage(messages.from)}
                value={range.lower ?? Number.NaN}
                onChange={(value) =>
                  labelmaps.setBrush({ range: { ...range, lower: fromNumber(value) } })
                }
                data-guide="labelmap-from"
              />
              <NumberField
                label={intl.formatMessage(messages.to)}
                value={range.upper ?? Number.NaN}
                onChange={(value) =>
                  labelmaps.setBrush({ range: { ...range, upper: fromNumber(value) } })
                }
                data-guide="labelmap-to"
              />
              <p className="col-span-2 text-xs text-fg-muted">
                {intl.formatMessage(messages.thresholdHelp)}
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              isDisabled={!armed || brush.mode === "eraser"}
              onPress={() =>
                setNote(
                  intl.formatMessage(
                    labelmaps.interpolate() ? messages.interpolated : messages.nothingToInterpolate,
                  ),
                )
              }
              data-guide="labelmap-interpolate"
            >
              {intl.formatMessage(messages.interpolate)}
              <Kbd aria-hidden>I</Kbd>
            </Button>
          </div>
          {note && (
            <p role="status" className="text-xs text-fg-muted" data-guide="labelmap-note">
              {note}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {status && (
          <Badge tone={statusTones[status]} data-guide="annotation-status">
            {intl.formatMessage(statusMessages[status])}
          </Badge>
        )}
        {state?.value === undefined && !working ? (
          <span className="text-xs text-fg-muted">{intl.formatMessage(messages.none)}</span>
        ) : (
          saveState && (
            <span className="text-xs text-fg-muted" data-guide="labelmap-save-state">
              {saveState}
            </span>
          )
        )}
      </div>
      {loadError && (
        <p role="alert" className="text-xs text-error-fg">
          {intl.formatMessage(unreadable, { code: loadError })}
        </p>
      )}
      {state?.conflict && (
        <div
          className="flex flex-col gap-1 rounded-control border border-warn/40 bg-warn/10 p-2"
          data-guide="annotation-conflict"
        >
          <p className="text-xs">{intl.formatMessage(messages[state.conflict.reason])}</p>
          <div className="flex flex-wrap gap-2">
            {state.conflict.reason !== "accepted" && (
              <Button
                variant="primary"
                onPress={() => session.resolve(slotKey, "mine")}
                data-guide="keep-mine"
              >
                {intl.formatMessage(messages.keepMine)}
              </Button>
            )}
            <Button
              onPress={() => {
                // The strokes go too, with their device draft.
                store.discard(slotKey);
                session.resolve(slotKey, "theirs");
              }}
              data-guide="use-saved"
            >
              {intl.formatMessage(messages.useSaved)}
            </Button>
          </div>
        </div>
      )}
      {proposals.length > 0 && onSeries && (
        <section className="flex flex-col gap-1" data-guide="labelmap-proposals">
          <h4 className="text-xs font-semibold">{intl.formatMessage(messages.proposals)}</h4>
          <ul className="flex flex-col gap-1">
            {proposals.map((proposal) => {
              const actor = proposal.row.provenance.actor;
              const name =
                actor.kind === "processor"
                  ? intl.formatMessage(processorName, { id: actor.id, version: actor.version })
                  : actor.id;
              const isShown = labelmaps.shown.has(proposal.row.id);
              return (
                <li
                  key={proposal.row.id}
                  className="flex flex-wrap items-center gap-2 rounded-control border border-line px-2 py-1 text-xs"
                  data-guide="labelmap-proposal"
                >
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <Badge tone={statusTones[proposal.row.status]}>
                    {intl.formatMessage(statusMessages[proposal.row.status])}
                  </Badge>
                  <ToggleButton
                    isSelected={isShown}
                    onChange={() => labelmaps.toggle(proposal.row.id)}
                    isDisabled={geometry === null || proposal.body === undefined}
                    aria-label={intl.formatMessage(showProposal, { name })}
                    className="px-2 text-xs"
                    data-guide="labelmap-proposal-show"
                  >
                    {intl.formatMessage(messages.show)}
                  </ToggleButton>
                  {proposal.body === undefined && (
                    <p
                      role="alert"
                      className="basis-full text-error-fg"
                      data-guide="labelmap-proposal-unverifiable"
                    >
                      {intl.formatMessage(unverifiable)}
                    </p>
                  )}
                  {labelmaps.unreadable(proposal.row.id) && (
                    <p
                      role="alert"
                      className="basis-full text-error-fg"
                      data-guide="labelmap-proposal-unreadable"
                    >
                      {intl.formatMessage(unreadable, {
                        code: labelmaps.unreadable(proposal.row.id) ?? "",
                      })}
                    </p>
                  )}
                  {writable && state?.value === undefined && !working?.dirty && (
                    <Button
                      onPress={() => {
                        setStartError(null);
                        labelmaps
                          .start(slotKey, proposal)
                          .catch((error: unknown) => setStartError(errorMessage(intl, error)));
                      }}
                      isDisabled={proposal.body === undefined}
                      data-guide="labelmap-proposal-edit"
                    >
                      {intl.formatMessage(messages.edit)}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {startError && (
            <p role="alert" className="text-xs text-error-fg">
              {startError}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
