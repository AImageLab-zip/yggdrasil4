/**
 * One target of the open item in the task panel: its tasks rendered with `FieldRenderer`, each
 * with its annotation's status and, when a save met another version, the choice between the two.
 * The section's footer says how far its answers are saved and submits them.
 */
import { useQuery } from "@tanstack/react-query";
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, type BadgeTone, Button, cn } from "@yggdrasil/ui";
import { type ReactNode, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { type FieldContext, resolveFields } from "../fields/check.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { asText, openedQuery } from "../projects/data.ts";
import type { AnnotationStatus, OpenedAnnotation } from "./api.ts";
import { type AnnotationSession, editable, type SlotState } from "./session.ts";
import { keyOf, type Section } from "./tasks.ts";

export const statusMessages = defineMessages<AnnotationStatus>({
  draft: { id: "annotate.status.draft", defaultMessage: "Draft" },
  submitted: { id: "annotate.status.submitted", defaultMessage: "Submitted" },
  accepted: { id: "annotate.status.accepted", defaultMessage: "Accepted" },
  rejected: { id: "annotate.status.rejected", defaultMessage: "Rejected" },
  proposal: { id: "annotate.status.proposal", defaultMessage: "Proposal" },
});

export const statusTones: Record<AnnotationStatus, BadgeTone> = {
  draft: "neutral",
  submitted: "info",
  accepted: "ok",
  rejected: "error",
  proposal: "ash",
};

const messages = defineMessages({
  saving: { id: "annotate.saving", defaultMessage: "Saving…" },
  saved: { id: "annotate.saved", defaultMessage: "All changes saved." },
  savedLocally: { id: "annotate.savedLocally", defaultMessage: "Saved on this device." },
  unsaved: { id: "annotate.unsaved", defaultMessage: "Unsaved changes." },
  offline: {
    id: "annotate.offline",
    defaultMessage: "Cannot reach the server. Changes are kept on this device and saved later.",
  },
  choose: { id: "annotate.choose", defaultMessage: "Choose which version to keep." },
  recovered: {
    id: "annotate.recovered",
    defaultMessage: "Recovered unsaved changes from this device.",
  },
  submit: { id: "annotate.submit", defaultMessage: "Submit" },
  submitted: { id: "annotate.submitted", defaultMessage: "Submitted." },
  missing: { id: "annotate.missing", defaultMessage: "Answer the required tasks first." },
  readOnly: {
    id: "annotate.readOnly",
    defaultMessage: "You can view these tasks but not answer them.",
  },
  conflictChanged: {
    id: "annotate.conflict.changed",
    defaultMessage: "This answer was changed in another tab or on another device.",
  },
  conflictAccepted: {
    id: "annotate.conflict.accepted",
    defaultMessage: "A reviewer accepted this answer, so it can no longer change.",
  },
  conflictDeleted: {
    id: "annotate.conflict.deleted",
    defaultMessage: "This answer was deleted in another tab or on another device.",
  },
  keepMine: { id: "annotate.keepMine", defaultMessage: "Keep my answer" },
  useSaved: { id: "annotate.useSaved", defaultMessage: "Use the saved answer" },
  discardMine: { id: "annotate.discardMine", defaultMessage: "Discard my changes" },
  savedVersion: { id: "annotate.savedVersion", defaultMessage: "Saved answer" },
  noSavedValue: { id: "annotate.noSavedValue", defaultMessage: "No saved answer." },
  reason: { id: "annotate.reason", defaultMessage: "Reviewer's reason" },
  unreadableReason: {
    id: "annotate.unreadableReason",
    defaultMessage: "The reason cannot be decrypted.",
  },
});

const saveError = defineMessage<{ code: string }>({
  id: "annotate.saveError",
  defaultMessage: "Not saved ({code}).",
});

/** How far the section's answers are saved, worst first. */
function saveState(states: readonly SlotState[]): ReactNode {
  if (states.some((s) => s.conflict)) return <FormattedMessage {...messages.choose} />;
  const failed = states.find((s) => s.error && s.error !== "offline");
  if (failed?.error) return <FormattedMessage {...saveError} values={{ code: failed.error }} />;
  if (states.some((s) => s.error === "offline")) return <FormattedMessage {...messages.offline} />;
  if (states.some((s) => s.saving)) return <FormattedMessage {...messages.saving} />;
  const dirty = states.filter((s) => s.dirty);
  if (dirty.length > 0) {
    return dirty.every((s) => s.local) ? (
      <FormattedMessage {...messages.savedLocally} />
    ) : (
      <FormattedMessage {...messages.unsaved} />
    );
  }
  if (states.some((s) => s.server)) return <FormattedMessage {...messages.saved} />;
  return null;
}

/** The rejection reason of the reader's annotation, decrypted. */
function ReviewReason({ projectId, row }: { projectId: string; row: OpenedAnnotation["row"] }) {
  const reason = row.review?.reason ?? null;
  const opened = useQuery({
    ...openedQuery(projectId, reason ?? { id: "", enc: "", epoch: 0 }, "audit-reason"),
    enabled: reason !== null,
  });
  if (!reason) return null;
  const text = opened.data ? asText(opened.data) : null;
  return (
    <p className="text-sm" data-guide="review-reason">
      <span className="text-fg-muted">
        <FormattedMessage {...messages.reason} />:{" "}
      </span>
      {text ?? (opened.isError ? <FormattedMessage {...messages.unreadableReason} /> : "…")}
    </p>
  );
}

interface ConflictProps {
  state: SlotState;
  task: Task;
  registry: PluginRegistry;
  onResolve: (choice: "mine" | "theirs") => void;
}

/** The two versions of an answer, and the reader's choice between them. */
function ConflictCard({ state, task, registry, onResolve }: ConflictProps) {
  const intl = useIntl();
  const conflict = state.conflict;
  if (!conflict) return null;
  const text = {
    changed: messages.conflictChanged,
    accepted: messages.conflictAccepted,
    deleted: messages.conflictDeleted,
  }[conflict.reason];
  const saved = conflict.server?.body;
  return (
    <fieldset
      className="flex flex-col gap-2 rounded-control border border-warn/40 bg-warn/10 p-2"
      data-guide="annotation-conflict"
    >
      <legend className="float-start text-sm">
        <FormattedMessage {...text} />
      </legend>
      {saved === undefined ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noSavedValue} />
        </p>
      ) : (
        <FieldRenderer
          fields={[
            {
              ...task,
              id: `${task.id}-saved`,
              name: intl.formatMessage(messages.savedVersion),
              showIf: undefined,
              required: false,
            },
          ]}
          values={{ [`${task.id}-saved`]: saved }}
          onChange={() => {}}
          registry={registry}
          disabled
          density="compact"
        />
      )}
      <div className="flex flex-wrap gap-2">
        {conflict.reason !== "accepted" && (
          <Button variant="primary" onPress={() => onResolve("mine")} data-guide="keep-mine">
            <FormattedMessage {...messages.keepMine} />
          </Button>
        )}
        <Button onPress={() => onResolve("theirs")} data-guide="use-saved">
          <FormattedMessage
            {...(conflict.reason === "accepted" ? messages.discardMine : messages.useSaved)}
          />
        </Button>
      </div>
    </fieldset>
  );
}

export interface AnnotateSectionProps {
  projectId: string;
  section: Section;
  heading: ReactNode;
  /** The slots of the session, by key. */
  slots: ReadonlyMap<string, SlotState>;
  session: AnnotationSession;
  registry: PluginRegistry;
  context: FieldContext;
  /** The reader's own annotations as last listed, for their reviews. */
  mine: ReadonlyMap<string, OpenedAnnotation>;
  canWrite: boolean;
  /** The task number keys go to. */
  active: string | undefined;
  onActivate: (key: string) => void;
  onChange: (key: string, task: Task, value: unknown) => void;
  onSubmitted: () => void;
  /** Rendered between the heading and the tasks (the image choice of an asset section). */
  children?: ReactNode;
}

export function AnnotateSection({
  projectId,
  section,
  heading,
  slots,
  session,
  registry,
  context,
  mine,
  canWrite,
  active,
  onActivate,
  onChange,
  onSubmitted,
  children,
}: AnnotateSectionProps) {
  const intl = useIntl();
  const [showMissing, setShowMissing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const keys = section.tasks.map((task) => keyOf(section, task));
  const states = keys.flatMap((key) => slots.get(key) ?? []);
  const values = Object.fromEntries(
    section.tasks.map((task) => [task.id, slots.get(keyOf(section, task))?.value]),
  );
  const resolved = resolveFields(section.tasks, values, registry, context);
  const visible = resolved.filter((field) => field.visible);
  const toSubmit = visible
    .map(({ field }) => slots.get(keyOf(section, field as Task)))
    .filter(
      (state): state is SlotState =>
        state !== undefined &&
        state.value !== undefined &&
        editable(state) &&
        (state.dirty || state.server?.status === "draft" || state.server?.status === "rejected"),
    );
  const recovered = states.some((state) => state.recovered);
  const allSubmitted =
    visible.length > 0 &&
    visible.every(({ field }) => {
      const status = slots.get(keyOf(section, field as Task))?.server?.status;
      return status === "submitted" || status === "accepted";
    });

  const submit = async () => {
    setSubmitError(null);
    if (visible.some(({ problem }) => problem)) {
      setShowMissing(true);
      setSubmitError(intl.formatMessage(messages.missing));
      return;
    }
    setSubmitting(true);
    try {
      await session.submit(toSubmit.map((state) => keyOf(section, taskOf(section, state))));
      onSubmitted();
    } catch (error) {
      const code = error instanceof Error && "kind" in error ? String(error.kind) : "error";
      setSubmitError(intl.formatMessage(saveError, { code }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="flex flex-col gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0"
      data-guide={`task-section-${section.level}`}
    >
      <h3 className="text-sm font-semibold">{heading}</h3>
      {children}
      {recovered && (
        <p role="status" className="text-sm text-info-fg" data-guide="draft-recovered">
          <FormattedMessage {...messages.recovered} />
        </p>
      )}
      {!canWrite && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.readOnly} />
        </p>
      )}
      {visible.map(({ field }) => {
        const task = field as Task;
        const key = keyOf(section, task);
        const state = slots.get(key);
        const status = state?.server?.status;
        const row = state?.server ? mine.get(state.server.id) : undefined;
        const hasKeys = registry.annotationType(task.type)?.numberKeys !== undefined;
        return (
          <div
            key={key}
            className={cn(
              "flex flex-col gap-1.5 rounded-control border-s-2 ps-2",
              active === key ? "border-ash-500" : "border-transparent",
            )}
            data-guide={`task-${task.id}`}
            data-active={active === key || undefined}
            onFocusCapture={() => hasKeys && onActivate(key)}
          >
            <FieldRenderer
              fields={[task]}
              values={values}
              onChange={(_, value) => onChange(key, task, value)}
              registry={registry}
              context={context}
              showMissing={showMissing}
              disabled={!canWrite || !state || !editable(state)}
              density="compact"
            />
            {status && (
              <div className="flex items-center gap-2">
                <Badge tone={statusTones[status]} data-guide="annotation-status">
                  {intl.formatMessage(statusMessages[status])}
                </Badge>
              </div>
            )}
            {status === "rejected" && row && <ReviewReason projectId={projectId} row={row.row} />}
            {state?.conflict && (
              <ConflictCard
                state={state}
                task={task}
                registry={registry}
                onResolve={(choice) => session.resolve(key, choice)}
              />
            )}
          </div>
        );
      })}
      {canWrite && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1 text-xs text-fg-muted"
            data-guide="save-state"
          >
            {saveState(states)}
          </p>
          <Button
            variant="primary"
            onPress={() => void submit()}
            isDisabled={submitting || toSubmit.length === 0}
            data-guide="submit-tasks"
          >
            <FormattedMessage
              {...(allSubmitted && toSubmit.length === 0 ? messages.submitted : messages.submit)}
            />
          </Button>
        </div>
      )}
      {submitError && (
        <p role="alert" className="text-sm text-error-fg" data-guide="submit-error">
          {submitError}
        </p>
      )}
    </section>
  );
}

function taskOf(section: Section, state: SlotState): Task {
  const task = section.tasks.find((t) => t.id === state.info.taskId);
  if (!task) throw new Error(`no task ${state.info.taskId}`);
  return task;
}
