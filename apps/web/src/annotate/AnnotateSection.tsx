/**
 * One target of the open item in the task panel: its tasks rendered with `FieldRenderer`, each
 * with its annotation's status and, when a save met another version, the choice between the two.
 * The section's footer says how far its answers are saved and submits them.
 */
import { useQuery } from "@tanstack/react-query";
import {
  AnnotationServicesContext,
  type PluginRegistry,
  type StoredFile,
  useAnnotationServices,
} from "@yggdrasil/plugin-api";
import type { Name, Task, Text, ValueTextBody } from "@yggdrasil/specs";
import { Badge, Button, cn } from "@yggdrasil/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { type FieldContext, resolveFields } from "../fields/check.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { GuidelineCards } from "../guides/GuidelineCards.tsx";
import { asText, openedQuery } from "../projects/data.ts";
import type { AssetParent } from "../upload/sealing.ts";
import { AssistPanel } from "./AssistPanel.tsx";
import type { OpenedAnnotation } from "./api.ts";
import { DictationPanel } from "./DictationPanel.tsx";
import { LabelmapTaskField } from "./LabelmapTaskField.tsx";
import type { WorkspaceLabelmaps } from "./labelmaps.ts";
import type { LeaveHooks } from "./leave.ts";
import { Proposals, processorProposals } from "./Proposals.tsx";
import type { OnVerdict } from "./ReviewSection.tsx";
import { missingRegions, regionContext, regionFields } from "./regions.ts";
import type { ReviewDrafts } from "./reviews.ts";
import { ShapeTaskField, shapeNames } from "./ShapeTaskField.tsx";
import {
  type AnnotationSession,
  editable,
  type SlotState,
  slotKey,
  withdrawable,
} from "./session.ts";
import type { WorkspaceShapes } from "./shapes.ts";
import { statusMessages, statusTones } from "./status.ts";
import { keyOf, type RegionParent, type RegionSection, type Section } from "./tasks.ts";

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

/** Manifest text as shown here: opened names, or a placeholder for one that could not be opened. */
const shown = (name: Name | Text) => (typeof name === "string" ? name : "…");

const missingRegion = defineMessage<{ task: string; shape: string }>({
  id: "annotate.missingRegion",
  defaultMessage: "Answer {task} for {shape} first.",
});
const frameMaskName = defineMessage<{ task: string; frame: number }>({
  id: "annotate.frameMask",
  defaultMessage: "{task}, frame {frame}",
});
const regionHeading = defineMessage<{ name: string }>({
  id: "annotate.regionHeading",
  defaultMessage: "{name}: region tasks",
});

const saveError = defineMessage<{ code: string }>({
  id: "annotate.saveError",
  defaultMessage: "Not saved ({code}).",
});

/** How far the section's answers are saved, worst first; `masks` are labelmaps not saved yet. */
function saveState(states: readonly SlotState[], masks: "saving" | "unsaved" | null): ReactNode {
  if (states.some((s) => s.conflict)) return <FormattedMessage {...messages.choose} />;
  if (masks === "saving") return <FormattedMessage {...messages.saving} />;
  if (masks === "unsaved") return <FormattedMessage {...messages.unsaved} />;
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
  /** A field's new value; `derivedFrom` names a proposal the value was taken from. */
  onChange: (key: string, task: Task, value: unknown, derivedFrom?: readonly string[]) => void;
  onSubmitted: () => void;
  /** The reader may accept and reject (processor proposals, here). */
  canReview: boolean;
  onVerdict: OnVerdict;
  /** The reviewer's verdict drafts. */
  reviews: ReviewDrafts;
  taskName: (task: Task) => string;
  /** Geometry tasks, the armed tool and the reader's shapes. */
  shapes: WorkspaceShapes;
  /** The keys that arm geometry tasks' tools, by task ID. */
  toolKeys: ReadonlyMap<string, string>;
  /** Labelmap tasks, the brush and the reader's masks. */
  labelmaps: WorkspaceLabelmaps;
  /** The patient's annotations, opened (processor proposals for labelmap tasks). */
  annotations: readonly OpenedAnnotation[];
  /** The manifest's guideline per task ID (`guides.tasks`), shown with the task's label cards. */
  guidelines?: Readonly<Record<string, Text | undefined>>;
  /** Rendered between the heading and the tasks (the image choice of an asset section). */
  children?: ReactNode;
  /** The reader's shapes and saved masks on the section's target. */
  parents?: readonly RegionParent[];
  /** The region-level tasks the panel renders for a geometry or labelmap task. */
  regionTasks?: (taskId: string) => readonly Task[];
  /** Stores a file attached on the section's target; none for readers who may not. */
  attach?: (file: File) => Promise<StoredFile>;
  /** Where dictation recordings on the section's target are filed. */
  recordParent?: AssetParent;
  /**
   * How answers become submitted (manifest `settings.submission`, spec §6): `auto` (the default)
   * submits each complete, valid answer as it saves, with no Submit button; `explicit` waits for
   * the reader's Submit.
   */
  submission?: "auto" | "explicit";
  /** The reader may answer, outside annotation mode (spec §12): the panel says how, not this. */
  viewing?: boolean;
  /**
   * What leaving annotation mode or the item runs: with explicit submission, the section submits
   * what the reader answered (spec §6), as its Submit button does.
   */
  leave?: LeaveHooks;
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
  canReview,
  onVerdict,
  reviews,
  taskName,
  shapes,
  toolKeys,
  labelmaps,
  annotations,
  guidelines,
  children,
  parents = [],
  regionTasks = () => [],
  attach,
  recordParent,
  submission = "auto",
  viewing = false,
  leave,
}: AnnotateSectionProps) {
  const intl = useIntl();
  // The panel's services, with file storage on this section's target.
  const outer = useAnnotationServices();
  const services = useMemo(() => ({ ...outer, attach }), [outer, attach]);
  const [showMissing, setShowMissing] = useState(false);
  // Masks not saved yet: their strokes are saved before the section is submitted.
  const { store } = labelmaps;
  useSyncExternalStore(store.subscribe, store.getVersion);
  /** A video's frames' masks of a task here: one slot per frame. */
  const framesOf = (task: Task) =>
    [...slots].filter(
      ([, state]) =>
        state.info.frame !== undefined &&
        state.info.taskId === task.id &&
        state.info.target.id === section.target.id,
    );
  const isFramed = (task: Task) => section.frames?.has(task.id) === true;
  const maskKeys = section.tasks
    .filter((task) => labelmaps.tasks.has(task.id))
    .flatMap((task) =>
      isFramed(task) ? framesOf(task).map(([key]) => key) : [keyOf(section, task)],
    );
  const maskStates = maskKeys.map((key) => store.state(key));
  const masks = maskStates.some((m) => m?.saving)
    ? "saving"
    : maskStates.some((m) => m?.dirty)
      ? "unsaved"
      : null;
  const maskError = maskStates.find((m) => m?.error)?.error;
  const [queued, setQueued] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** The reader's live shapes of a geometry task on the section's target. */
  const shapesOf = (task: Task) =>
    [...slots].filter(
      ([, state]) =>
        state.info.shape !== undefined &&
        state.info.taskId === task.id &&
        state.info.target.id === section.target.id &&
        state.value !== undefined,
    );
  const isShape = (task: Task) => shapes.tasks.has(task.id);
  /** Every slot of a task here: its answer, or its shapes. */
  const slotsOfTask = (task: Task): (readonly [string, SlotState])[] => {
    if (isShape(task)) return shapesOf(task);
    if (isFramed(task)) return framesOf(task);
    const key = keyOf(section, task);
    const state = slots.get(key);
    return state ? [[key, state]] : [];
  };
  // Region answers on the reader's shapes and masks here, of the tasks they show (show-if).
  const regionSlots = parents.flatMap((parent) =>
    regionFields(regionTasks(parent.taskId), slots, parent, registry, context)
      .filter(({ visible }) => visible)
      .flatMap(({ field }): (readonly [string, SlotState])[] => {
        const key = slotKey(field.id, parent.id);
        const state = slots.get(key);
        return state ? [[key, state]] : [];
      }),
  );
  // Region answers hidden by show-if: their drafts are withdrawn when the section is submitted.
  const hiddenRegionSlots = parents.flatMap((parent) =>
    regionFields(regionTasks(parent.taskId), slots, parent, registry, context)
      .filter(({ visible }) => !visible)
      .flatMap(({ field }): (readonly [string, SlotState])[] => {
        const key = slotKey(field.id, parent.id);
        const state = slots.get(key);
        return state ? [[key, state]] : [];
      }),
  );
  const missing = missingRegions(regionTasks, registry, slots, parents, context);
  const states = [
    ...section.tasks.flatMap((task) => slotsOfTask(task).map(([, state]) => state)),
    ...regionSlots.map(([, state]) => state),
  ];
  // A geometry task is answered once it has a shape: its first one stands for it.
  const values = Object.fromEntries(
    section.tasks.map((task) => [
      task.id,
      isShape(task)
        ? (shapesOf(task)[0]?.[1].value as { body?: unknown } | undefined)?.body
        : isFramed(task)
          ? framesOf(task).find(([, state]) => state.value !== undefined)?.[1].value
          : slots.get(keyOf(section, task))?.value,
    ]),
  );
  const resolved = resolveFields(section.tasks, values, registry, context);
  const visible = resolved.filter((field) => field.visible);
  // A task of a type this app cannot show (a catalog plugin not loaded; withdrawn built-in types
  // never reach the panel, `sectionsOf`) is not the reader's to answer: it neither blocks Submit nor counts as unanswered.
  const answerable = visible.filter(({ problem }) => problem?.code !== "config");
  // Shapes and masks first: a region answer's annotation must be on the server before it.
  const toSubmit = [
    ...visible.flatMap(({ field }) => slotsOfTask(field as Task)),
    ...regionSlots,
  ].filter(
    ([, state]) =>
      state.value !== undefined &&
      editable(state) &&
      (state.dirty || state.server?.status === "draft" || state.server?.status === "rejected"),
  );
  // Drafts of tasks hidden by show-if (spec §6: hidden tasks are unanswered): submitting the
  // section deletes them, so no draft of a question the reader was not asked stays behind.
  // Submitted and reviewed annotations stay; masks stay with their labelmap store.
  const toWithdraw = [
    ...resolved
      .filter(({ visible, field }) => !visible && !labelmaps.tasks.has(field.id))
      .flatMap(({ field }) => slotsOfTask(field as Task)),
    ...hiddenRegionSlots,
  ]
    .filter(([, state]) => state.value !== undefined && withdrawable(state))
    .map(([key]) => key);
  const recovered = states.some((state) => state.recovered);
  const done = (state: SlotState | undefined) =>
    state?.server?.status === "submitted" || state?.server?.status === "accepted";
  const allSubmitted =
    answerable.length > 0 &&
    answerable.every(({ field }) => {
      const task = field as Task;
      if (isFramed(task)) {
        const answered = framesOf(task).filter(([, state]) => state.value !== undefined);
        return answered.length > 0 && answered.every(([, state]) => done(state));
      }
      if (!isShape(task)) return done(slots.get(keyOf(section, task)));
      return shapesOf(task).every(([, state]) => done(state));
    }) &&
    missing.length === 0 &&
    regionSlots.every(([, state]) => state.value === undefined || done(state)) &&
    states.some((state) => done(state));

  /** What the reader calls a shape or mask: its list name ("Lesion 2"), or its task's name. */
  const parentNames = new Map<string, string>();
  for (const task of section.tasks) {
    const entry = shapes.tasks.get(task.id);
    if (entry) {
      for (const [key, name] of shapeNames(intl, entry, shapesOf(task), shown)) {
        parentNames.set(key, name);
      }
    } else if (isFramed(task)) {
      for (const [key, state] of framesOf(task)) {
        parentNames.set(
          key,
          intl.formatMessage(frameMaskName, {
            task: taskName(task),
            frame: (state.info.frame ?? 0) + 1,
          }),
        );
      }
    } else if (labelmaps.tasks.has(task.id)) {
      parentNames.set(keyOf(section, task), taskName(task));
    }
  }

  /**
   * Auto submission (spec §6): which of the section's slots hold a complete answer. A form task's
   * answer is complete when it is given and valid (no problem: required, bounds, the type's
   * rules); a shape, a mask (saved: its body names the mask) or a video frame's mask once it
   * exists; a region answer when given and valid. Tasks hidden by show-if are never complete, so
   * their answers stay drafts.
   */
  const auto = submission === "auto";
  const ready = new Set<string>();
  if (auto) {
    for (const { field, problem } of answerable) {
      const task = field as Task;
      const form = !isShape(task) && !isFramed(task) && !labelmaps.tasks.has(task.id);
      if (form && problem) continue;
      for (const [key, state] of slotsOfTask(task)) {
        if (state.value !== undefined) ready.add(key);
      }
    }
    for (const parent of parents) {
      for (const { field, visible, problem } of regionFields(
        regionTasks(parent.taskId),
        slots,
        parent,
        registry,
        context,
      )) {
        const key = slotKey(field.id, parent.id);
        if (visible && !problem && slots.get(key)?.value !== undefined) ready.add(key);
      }
    }
  }
  const ownKeys = [
    ...section.tasks.flatMap((task) => slotsOfTask(task).map(([key]) => key)),
    ...regionSlots.map(([key]) => key),
  ];
  // The session decides each save's status from this (`autoSubmits`); a saved draft that is
  // complete now is submitted at once.
  const promote = [...ready].filter((key) => {
    const state = slots.get(key);
    return state?.server?.status === "draft" && !state.dirty && !state.saving && editable(state);
  });
  const readyKey = [...ready].sort().join("|");
  useEffect(() => {
    for (const key of ownKeys) session.markComplete(key, ready.has(key));
  }, [readyKey, ownKeys.join("|")]);
  const promoteKey = promote.join("|");
  useEffect(() => {
    if (!auto || !canWrite || promote.length === 0) return;
    session.submit(promote).catch(() => {
      // A failed submission stays a draft; the slot says why, and the next save tries again.
    });
  }, [promoteKey]);
  // A save that submitted an answer: others' opinions may show now (independent tasks).
  const submittedCount = states.filter((state) => done(state)).length;
  const [seenSubmitted, setSeenSubmitted] = useState(submittedCount);
  useEffect(() => {
    if (auto && submittedCount > seenSubmitted) onSubmitted();
    setSeenSubmitted(submittedCount);
  }, [submittedCount]);

  const submit = async () => {
    setSubmitError(null);
    if (masks) {
      // Submitted once the masks are saved (the effect below).
      setQueued(true);
      void store.flush(maskKeys);
      return;
    }
    if (answerable.some(({ problem }) => problem)) {
      setShowMissing(true);
      setSubmitError(intl.formatMessage(messages.missing));
      return;
    }
    const [first] = missing;
    if (first) {
      // Named, and its shape selected so its region tasks show.
      setShowMissing(true);
      if (shapes.tasks.has(first.parent.taskId)) shapes.select(first.parent.key);
      setSubmitError(
        intl.formatMessage(missingRegion, {
          task: taskName(first.task),
          shape: parentNames.get(first.parent.key) ?? "",
        }),
      );
      return;
    }
    setSubmitting(true);
    try {
      await session.submit(toSubmit.map(([key]) => key));
      await session.withdraw(toWithdraw);
      onSubmitted();
    } catch (error) {
      const code = error instanceof Error && "kind" in error ? String(error.kind) : "error";
      setSubmitError(intl.formatMessage(saveError, { code }));
    } finally {
      setSubmitting(false);
    }
  };

  // Explicit submission: leaving submits what there is to submit (a mask is saved first).
  const leaving = useRef<() => void>(() => {});
  leaving.current = () => {
    if (toSubmit.length > 0 || toWithdraw.length > 0 || masks !== null) void submit();
  };
  useEffect(() => {
    if (auto || !leave) return;
    return leave.add(() => leaving.current());
  }, [auto, leave]);

  useEffect(() => {
    if (!queued) return;
    if (maskError) {
      setQueued(false);
      setSubmitError(intl.formatMessage(saveError, { code: maskError }));
    } else if (!masks) {
      setQueued(false);
      void submit();
    }
  }, [queued, masks, maskError]);

  /**
   * A task's card in the panel: bordered and spaced apart from the next, so it is plain where one
   * annotation ends and the next starts; the task the number keys go to is outlined.
   */
  const taskCard = (isActive: boolean) =>
    cn(
      "relative flex flex-col gap-2 rounded-panel border bg-surface p-3",
      isActive ? "border-ash-500 ring-1 ring-ash-500" : "border-line",
    );

  /** A task answered as a field: its value, status, review, proposals and conflict. */
  const fieldBlock = (
    key: string,
    task: Task,
    values: Readonly<Record<string, unknown>>,
    context: FieldContext,
    targetId: string,
    nested = false,
  ): ReactNode => {
    const state = slots.get(key);
    const status = state?.server?.status;
    const row = state?.server ? mine.get(state.server.id) : undefined;
    const hasKeys = registry.annotationType(task.type)?.numberKeys !== undefined;
    return (
      <div
        key={key}
        className={
          nested
            ? cn(
                "flex flex-col gap-1.5 rounded-control border-s-2 ps-2",
                active === key ? "border-ash-500" : "border-transparent",
              )
            : taskCard(active === key)
        }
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
        {task.type.startsWith("ygg.value.text@") && (
          <DictationPanel
            task={task}
            value={values[task.id] as ValueTextBody | undefined}
            onChange={(body) => onChange(key, task, body)}
            canWrite={canWrite && !!state && editable(state)}
            projectId={projectId}
            parent={recordParent}
          />
        )}
        <GuidelineCards
          task={task}
          registry={registry}
          guideline={guidelines?.[task.id]}
          text={shown}
          projectId={projectId}
        />
        {status && (
          // On a task's card the status sits on its top border, beside the task's name, over an
          // opaque backing: the tones' fills are translucent, so the border would show through.
          <div
            className={
              nested
                ? "flex items-center gap-2"
                : "absolute -top-2.5 end-3 rounded-control bg-surface"
            }
          >
            <Badge tone={statusTones[status]} data-guide="annotation-status">
              {intl.formatMessage(statusMessages[status])}
            </Badge>
          </div>
        )}
        {status === "rejected" && row && <ReviewReason projectId={projectId} row={row.row} />}
        <Proposals
          task={task}
          proposals={processorProposals(annotations, task.id, targetId)}
          registry={registry}
          withBodies
          canReview={canReview}
          canWrite={canWrite && !!state && editable(state)}
          taskName={taskName(task)}
          onAdopt={(proposal) => onChange(key, task, proposal.body, [proposal.row.id])}
          onVerdict={onVerdict}
          reviews={reviews}
        />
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
  };

  /** A shape's or mask's region-level tasks, under it. */
  const regionBlock = (region: RegionSection | undefined): ReactNode => {
    if (!region) return null;
    const tasks = regionTasks(region.parent.taskId);
    if (tasks.length === 0) return null;
    const { id } = region.parent;
    const regionValues = Object.fromEntries(
      tasks.map((task) => [task.id, slots.get(slotKey(task.id, id))?.value]),
    );
    const inner = regionContext(context, region.parent);
    const name = parentNames.get(region.parent.key) ?? "";
    return (
      <section
        className="flex flex-col gap-2 border-t border-line pt-2"
        aria-label={intl.formatMessage(regionHeading, { name })}
        data-guide="region-tasks"
        data-parent={id}
      >
        <h4 className="text-xs font-semibold">{intl.formatMessage(regionHeading, { name })}</h4>
        {resolveFields(tasks, regionValues, registry, inner)
          .filter((field) => field.visible)
          .map(({ field }) =>
            fieldBlock(slotKey(field.id, id), field as Task, regionValues, inner, id, true),
          )}
      </section>
    );
  };
  const regionOfTask = (task: Task) =>
    section.regions?.find((region) => region.parent.taskId === task.id);

  return (
    <AnnotationServicesContext.Provider value={services}>
      <section
        className="flex flex-col gap-4 border-t border-line pt-3 first:border-t-0 first:pt-0"
        data-guide={`task-section-${section.level}`}
      >
        <h3 className="text-sm font-semibold">{heading}</h3>
        {children}
        {recovered && (
          <p role="status" className="text-sm text-info-fg" data-guide="draft-recovered">
            <FormattedMessage {...messages.recovered} />
          </p>
        )}
        {!canWrite && !viewing && (
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.readOnly} />
          </p>
        )}
        {visible.map(({ field, problem, required }) => {
          const task = field as Task;
          const key = keyOf(section, task);
          const entry = shapes.tasks.get(task.id);
          if (entry) {
            return (
              <div
                key={key}
                className={taskCard(active === key)}
                data-guide={`task-${task.id}`}
                data-active={active === key || undefined}
                onFocusCapture={() => onActivate(key)}
              >
                <ShapeTaskField
                  projectId={projectId}
                  task={task}
                  entry={entry}
                  states={shapesOf(task)}
                  shapes={shapes}
                  canWrite={canWrite}
                  required={required}
                  missing={showMissing && problem?.code === "required"}
                  toolKey={toolKeys.get(task.id)}
                  active={active === key}
                  text={(name) => (typeof name === "string" ? name : "…")}
                  region={regionBlock(regionOfTask(task))}
                />
                {entry.type.shape.geometry === "Polygon" && (
                  <AssistPanel
                    task={task}
                    target={section.target}
                    labels={entry.labels}
                    canWrite={canWrite}
                    text={(name) => (typeof name === "string" ? name : "…")}
                  />
                )}
                <GuidelineCards
                  task={task}
                  registry={registry}
                  guideline={guidelines?.[task.id]}
                  text={shown}
                  projectId={projectId}
                />
                <Proposals
                  task={task}
                  proposals={processorProposals(annotations, task.id, section.target.id)}
                  registry={registry}
                  withBodies
                  canReview={canReview}
                  canWrite={canWrite}
                  taskName={taskName(task)}
                  onAdopt={(proposal) => shapes.adopt(proposal)}
                  onShow={(proposal) => shapes.reveal(proposal)}
                  onVerdict={onVerdict}
                  reviews={reviews}
                  taken={shapes.taken}
                />
              </div>
            );
          }
          const mask = labelmaps.tasks.get(task.id);
          if (mask) {
            const maskServer = slots.get(key)?.server;
            const maskRow = maskServer ? mine.get(maskServer.id) : undefined;
            const proposals = processorProposals(annotations, task.id, section.target.id);
            return (
              <div
                key={key}
                className={taskCard(active === key)}
                data-guide={`task-${task.id}`}
                data-active={active === key || undefined}
                onFocusCapture={() => onActivate(key)}
              >
                <LabelmapTaskField
                  projectId={projectId}
                  task={task}
                  target={section.target}
                  entry={mask}
                  slotKey={key}
                  state={slots.get(key)}
                  labelmaps={labelmaps}
                  session={session}
                  canWrite={canWrite}
                  required={required}
                  missing={showMissing && problem?.code === "required"}
                  active={active === key}
                  proposals={proposals}
                  renderProposals={(extra) => (
                    <Proposals
                      task={task}
                      proposals={proposals}
                      registry={registry}
                      withBodies={false}
                      canReview={canReview}
                      canWrite={canWrite}
                      taskName={taskName(task)}
                      onAdopt={() => {}}
                      onVerdict={onVerdict}
                      reviews={reviews}
                      {...extra}
                    />
                  )}
                  text={(name) => (typeof name === "string" ? name : "…")}
                  {...(isFramed(task) && {
                    frame: section.frames?.get(task.id) ?? null,
                    // Frames with a mask: saved, or strokes not saved yet.
                    frames: framesOf(task)
                      .filter(
                        ([frameSlot, state]) =>
                          state.value !== undefined || labelmaps.store.state(frameSlot)?.dirty,
                      )
                      .map(([frameSlot, state]) => ({
                        frame: state.info.frame ?? 0,
                        key: frameSlot,
                      }))
                      .sort((a, b) => a.frame - b.frame),
                  })}
                />
                <AssistPanel
                  task={task}
                  target={section.target}
                  labels={mask.labels}
                  canWrite={canWrite}
                  text={(name) => (typeof name === "string" ? name : "…")}
                />
                <GuidelineCards
                  task={task}
                  registry={registry}
                  guideline={guidelines?.[task.id]}
                  text={shown}
                  projectId={projectId}
                />
                {maskRow?.row.status === "rejected" && (
                  <ReviewReason projectId={projectId} row={maskRow.row} />
                )}
                {regionBlock(regionOfTask(task))}
              </div>
            );
          }
          return fieldBlock(key, task, values, context, section.target.id);
        })}
        {canWrite && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              role="status"
              aria-live="polite"
              className="min-w-0 flex-1 text-xs text-fg-muted"
              data-guide="save-state"
            >
              {saveState(states, masks)}
            </p>
            {!auto && (
              <Button
                variant="primary"
                onPress={() => void submit()}
                // Hidden tasks' drafts alone still make Submit worth pressing: it deletes them.
                isDisabled={
                  submitting ||
                  queued ||
                  (toSubmit.length === 0 && toWithdraw.length === 0 && masks === null)
                }
                data-guide="submit-tasks"
              >
                <FormattedMessage
                  {...(allSubmitted && toSubmit.length === 0 && toWithdraw.length === 0
                    ? messages.submitted
                    : messages.submit)}
                />
              </Button>
            )}
          </div>
        )}
        {submitError && (
          <p role="alert" className="text-sm text-error-fg" data-guide="submit-error">
            {submitError}
          </p>
        )}
      </section>
    </AnnotationServicesContext.Provider>
  );
}
