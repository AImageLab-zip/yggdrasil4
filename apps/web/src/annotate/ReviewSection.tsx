/**
 * Review mode (spec §6 lifecycle): the submitted, proposed and reviewed annotations of one target,
 * each with its body read-only, its review, and Accept and Reject. A reason is optional and is
 * encrypted (`audit-reason`) before it leaves the page. The reason autosaves to a device draft as
 * it is typed (it survives Cancel and reloads), and a verdict that cannot be sent now waits on the
 * device and is retried (`reviews.ts`, WP-52). A shape's or mask's region-level answers (WP-56)
 * are listed under it, each with its own Accept and Reject.
 *
 * A task with several readers (WP-81) lists each reader's opinion with that reader's colour (the
 * one the viewers draw their shapes and masks in), then its consensus (`ConsensusCard`); an
 * annotator who is no reviewer sees the same, read-only, once the server shows them the others'.
 */
import { useQuery } from "@tanstack/react-query";
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, Button, Dialog, EmptyState, Modal, TextArea, ToggleButton } from "@yggdrasil/ui";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { useProposerName } from "../processors/names.tsx";
import { asText, openedQuery } from "../projects/data.ts";
import { AuthorBadge, AuthorProblem } from "./Authorship.tsx";
import { authorUnverified, type OpenedAnnotation, taskIdOf } from "./api.ts";
import { ConsensusCard, OpinionPick } from "./ConsensusCard.tsx";
import {
  consensusOf,
  isConsensus,
  opinionsOf,
  readerColours,
  readerKey,
  ruleOf,
} from "./consensus.ts";
import type { WorkspaceLabelmaps } from "./labelmaps.ts";
import type { ReviewDrafts, Verdict } from "./reviews.ts";
import { statusMessages, statusTones } from "./status.ts";
import type { Section } from "./tasks.ts";

const messages = defineMessages({
  nothing: { id: "review.nothing", defaultMessage: "Nothing to review here yet." },
  nothingNext: {
    id: "review.nothingNext",
    defaultMessage:
      "Answers show here once readers submit them, and processors' proposals once their jobs end.",
  },
  you: { id: "review.you", defaultMessage: "You" },
  accept: { id: "review.accept", defaultMessage: "Accept" },
  reject: { id: "review.reject", defaultMessage: "Reject" },
  reason: { id: "review.reason", defaultMessage: "Reason (optional)" },
  reasonHelp: {
    id: "review.reasonHelp",
    defaultMessage: "Encrypted with the project key. The author sees it with the verdict.",
  },
  cancel: { id: "review.cancel", defaultMessage: "Cancel" },
  unreadable: {
    id: "review.unreadable",
    defaultMessage: "This annotation cannot be decrypted or verified, so it cannot be accepted.",
  },
  reviewedReason: { id: "review.reviewedReason", defaultMessage: "Reason" },
  unreadableReason: {
    id: "review.unreadableReason",
    defaultMessage: "The reason cannot be decrypted.",
  },
  showMask: { id: "review.showMask", defaultMessage: "Show in the viewer" },
  regions: { id: "review.regions", defaultMessage: "Region tasks" },
  gone: { id: "review.gone", defaultMessage: "a deleted annotation" },
});

const readerLabel = defineMessage<{ n: number }>({
  id: "review.reader",
  defaultMessage: "Reader {n}",
});
const verdictTitle = defineMessage<{ verdict: string; task: string }>({
  id: "review.verdictTitle",
  defaultMessage: "{verdict}: {task}",
});

/** Statuses a reviewer acts on: everything but drafts. */
const REVIEWABLE = new Set(["submitted", "proposal", "accepted", "rejected"]);

export type { Verdict } from "./reviews.ts";

/** Gives a verdict on an annotation (its reason is the review draft's): sent, or queued. */
export type OnVerdict = (item: OpenedAnnotation, verdict: Verdict) => Promise<"sent" | "queued">;

const queuedMessage = defineMessage<{ verdict: string }>({
  id: "review.queued",
  defaultMessage: "{verdict} kept on this device; it is sent as soon as the server can be reached.",
});
const refusedMessage = defineMessage<{ code: string }>({
  id: "review.refused",
  defaultMessage: "The verdict was not accepted ({code}). Your reason is kept.",
});

/** A verdict waiting to be sent, or refused, for an annotation. */
export function VerdictState({ reviews, id }: { reviews: ReviewDrafts; id: string }) {
  const intl = useIntl();
  const states = useSyncExternalStore(reviews.subscribe, reviews.getSnapshot);
  const state = states.get(id);
  if (state?.queued) {
    const verdict = intl.formatMessage(
      state.queued.verdict === "accepted" ? messages.accept : messages.reject,
    );
    return (
      <p role="status" className="text-sm text-info-fg" data-guide="review-queued">
        {intl.formatMessage(queuedMessage, { verdict })}
      </p>
    );
  }
  if (state?.refused && state.error) {
    return (
      <p role="alert" className="text-sm text-error-fg" data-guide="review-refused">
        {intl.formatMessage(refusedMessage, { code: state.error })}
      </p>
    );
  }
  return null;
}

export interface ReviewSectionProps {
  projectId: string;
  section: Section;
  heading: ReactNode;
  annotations: readonly OpenedAnnotation[];
  registry: PluginRegistry;
  userId: string;
  /** Account emails by user ID, when the reviewer may list members. */
  emails: ReadonlyMap<string, string>;
  /** Names of authors without an email, stable across the panel. */
  readers: ReadonlyMap<string, number>;
  canReview: boolean;
  taskName: (task: Task) => string;
  onVerdict: OnVerdict;
  /** The reviewer's verdict drafts. */
  reviews: ReviewDrafts;
  /** Labelmap tasks, whose masks the reviewer shows in the viewer. */
  labelmaps?: WorkspaceLabelmaps;
  /** The region-level tasks of a geometry or labelmap task, whose answers show under its items. */
  regionTasks?: (taskId: string) => readonly Task[];
  /** The manifest version on screen, which a consensus is written under. */
  manifestVersion: number;
  /** Called after a consensus was written (the page refreshes its lists). */
  onRecorded?: () => void;
}

/** Whether a task asks for several readers' opinions on an item. */
export function multiReader(task: Task): boolean {
  return (task.readers ?? 1) > 1;
}

/** The reviewable annotations of `tasks` on `targetId`, task by task in their order. */
function reviewable(
  annotations: readonly OpenedAnnotation[],
  tasks: readonly Task[],
  targetId: string,
): { item: OpenedAnnotation; task: Task }[] {
  return tasks.flatMap((task) =>
    annotations
      .filter(
        ({ row }) =>
          row.deletedAt === null &&
          row.target.id === targetId &&
          row.task.split("@")[0] === task.id &&
          REVIEWABLE.has(row.status) &&
          !isConsensus(row),
      )
      .map((item) => ({ item, task })),
  );
}

function ExistingReason({ projectId, item }: { projectId: string; item: OpenedAnnotation }) {
  const reason = item.row.review?.reason ?? null;
  const opened = useQuery({
    ...openedQuery(projectId, reason ?? { id: "", enc: "", epoch: 0 }, "audit-reason"),
    enabled: reason !== null,
  });
  if (!reason) return null;
  const text = opened.data ? asText(opened.data) : null;
  return (
    <p className="text-sm" data-guide="review-reason">
      <span className="text-fg-muted">
        <FormattedMessage {...messages.reviewedReason} />:{" "}
      </span>
      {text ?? (opened.isError ? <FormattedMessage {...messages.unreadableReason} /> : "…")}
    </p>
  );
}

export interface PendingVerdict {
  readonly item: OpenedAnnotation;
  readonly task: Task;
  readonly verdict: Verdict;
}

export function VerdictDialog({
  pending,
  taskName,
  reviews,
  onClose,
  onConfirm,
}: {
  pending: PendingVerdict;
  taskName: string;
  reviews: ReviewDrafts;
  onClose: () => void;
  onConfirm: () => Promise<"sent" | "queued">;
}) {
  const intl = useIntl();
  const id = pending.item.row.id;
  const states = useSyncExternalStore(reviews.subscribe, reviews.getSnapshot);
  const reason = states.get(id)?.reason ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verdict = intl.formatMessage(
    pending.verdict === "accepted" ? messages.accept : messages.reject,
  );
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      // Sent, or kept on the device to be sent later: either way the dialog is done.
      await onConfirm();
      onClose();
    } catch (failure) {
      setError(errorMessage(intl, failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} data-guide="verdict-dialog">
      <Dialog title={intl.formatMessage(verdictTitle, { verdict, task: taskName })}>
        <TextArea
          label={intl.formatMessage(messages.reason)}
          description={intl.formatMessage(messages.reasonHelp)}
          value={reason}
          onChange={(text) => reviews.setReason(id, text)}
          rows={3}
          data-guide="verdict-reason"
        />
        {error && (
          <p role="alert" className="text-sm text-error-fg">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button onPress={onClose}>
            <FormattedMessage {...messages.cancel} />
          </Button>
          <Button
            variant={pending.verdict === "accepted" ? "primary" : "danger"}
            onPress={() => void confirm()}
            isDisabled={busy}
            data-guide="verdict-confirm"
          >
            {verdict}
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

export function ReviewSection({
  projectId,
  section,
  heading,
  annotations,
  registry,
  userId,
  emails,
  readers,
  canReview,
  taskName,
  onVerdict,
  reviews,
  labelmaps,
  regionTasks = () => [],
  manifestVersion,
  onRecorded = () => {},
}: ReviewSectionProps) {
  const intl = useIntl();
  const [pending, setPending] = useState<PendingVerdict | null>(null);
  const items = reviewable(annotations, section.tasks, section.target.id);
  const colours = readerColours(annotations);
  const consensusTasks = section.tasks.filter(
    (task) =>
      !registry.annotationType(task.type)?.shape &&
      (multiReader(task) ||
        annotations.some(
          ({ row }) =>
            row.consensus &&
            row.deletedAt === null &&
            row.target.id === section.target.id &&
            taskIdOf(row.task) === task.id,
        )),
  );
  /**
   * The frames a task's consensus is computed on, for masks of video frames (WP-87): those with
   * opinions or a consensus; one consensus for other tasks.
   */
  const consensusFrames = (task: Task): (number | undefined)[] => {
    const frames = new Set<number>();
    for (const { row } of annotations) {
      if (row.target.id !== section.target.id || taskIdOf(row.task) !== task.id) continue;
      if (row.deletedAt === null && typeof row.frame === "number") frames.add(row.frame);
    }
    return frames.size === 0 ? [undefined] : [...frames].sort((a, b) => a - b);
  };

  const proposer = useProposerName();
  const author = (item: OpenedAnnotation): string => {
    const actor = item.row.provenance.actor;
    if (actor.kind === "processor") return proposer(item);
    if (actor.id === userId) return intl.formatMessage(messages.you);
    return (
      emails.get(actor.id) ?? intl.formatMessage(readerLabel, { n: readers.get(actor.id) ?? 0 })
    );
  };

  const authorOf = (id: string): string => {
    const found = annotations.find(({ row }) => row.id === id);
    return found ? author(found) : intl.formatMessage(messages.gone);
  };

  const verdicts = (item: OpenedAnnotation, task: Task): ReactNode => (
    <>
      <ExistingReason projectId={projectId} item={item} />
      <VerdictState reviews={reviews} id={item.row.id} />
      {canReview && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            isDisabled={
              item.row.status === "accepted" || item.body === undefined || authorUnverified(item)
            }
            onPress={() => setPending({ item, task, verdict: "accepted" })}
            data-guide="review-accept"
          >
            <FormattedMessage {...messages.accept} />
          </Button>
          <Button
            isDisabled={item.row.status === "rejected"}
            onPress={() => setPending({ item, task, verdict: "rejected" })}
            data-guide="review-reject"
          >
            <FormattedMessage {...messages.reject} />
          </Button>
        </div>
      )}
    </>
  );

  const article = (item: OpenedAnnotation, task: Task, region?: boolean): ReactNode => {
    // The answers of the region-level tasks on this shape or mask.
    const regions = region ? [] : reviewable(annotations, regionTasks(task.id), item.row.id);
    return (
      <article
        key={item.row.id}
        className="flex flex-col gap-2 rounded-control border border-line p-2"
        data-guide={region ? "review-region-item" : "review-item"}
        data-annotation={item.row.id}
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{taskName(task)}</span>
          <span className="text-fg-muted">·</span>
          {!region && multiReader(task) && (
            <span
              aria-hidden
              className="size-3 shrink-0 rounded-full border border-line"
              style={{ backgroundColor: colours.get(readerKey(item.row)) }}
              data-guide="review-reader-colour"
            />
          )}
          <span className="min-w-0 truncate" data-guide="review-author">
            {author(item)}
          </span>
          <Badge tone={statusTones[item.row.status]} data-guide="annotation-status">
            {intl.formatMessage(statusMessages[item.row.status])}
          </Badge>
          <AuthorBadge item={item} />
        </div>
        <AuthorProblem item={item} review={canReview} />
        {item.body === undefined ? (
          <p className="text-sm text-error-fg" data-guide="review-unverifiable">
            <FormattedMessage {...messages.unreadable} />
          </p>
        ) : (
          <FieldRenderer
            fields={[{ ...task, showIf: undefined, required: false }]}
            values={{ [task.id]: item.body }}
            onChange={() => {}}
            registry={registry}
            disabled
            density="compact"
          />
        )}
        {labelmaps?.tasks.has(task.id) && item.body !== undefined && (
          <ToggleButton
            isSelected={labelmaps.shown.has(item.row.id)}
            onChange={() => labelmaps.toggle(item.row.id)}
            isDisabled={!labelmaps.geometryOf(item.row.target)}
            className="self-start px-2 text-xs"
            data-guide="review-show-mask"
          >
            <FormattedMessage {...messages.showMask} />
          </ToggleButton>
        )}
        {verdicts(item, task)}
        {canReview && !region && consensusTasks.includes(task) && (
          <OpinionPick
            projectId={projectId}
            task={task}
            taskRef={`${task.id}@${manifestVersion}`}
            item={item}
            consensus={consensusOf(
              annotations,
              task.id,
              section.target.id,
              item.row.frame ?? undefined,
            )}
            labelmaps={labelmaps}
            onRecorded={onRecorded}
          />
        )}
        {regions.length > 0 && (
          <section
            className="flex flex-col gap-2 border-t border-line pt-2"
            aria-label={intl.formatMessage(messages.regions)}
            data-guide="review-regions"
          >
            <h4 className="text-xs font-semibold">
              <FormattedMessage {...messages.regions} />
            </h4>
            {regions.map((entry) => article(entry.item, entry.task, true))}
          </section>
        )}
      </article>
    );
  };

  return (
    <section
      className="flex flex-col gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0"
      data-guide={`review-section-${section.level}`}
    >
      <h3 className="text-sm font-semibold">{heading}</h3>
      {items.length === 0 && consensusTasks.length === 0 && (
        <EmptyState
          size="compact"
          title={<FormattedMessage {...messages.nothing} />}
          description={<FormattedMessage {...messages.nothingNext} />}
          data-guide="review-empty"
        />
      )}
      {section.tasks.map((task) => [
        ...items.filter((entry) => entry.task === task).map(({ item }) => article(item, task)),
        ...(consensusTasks.includes(task) ? consensusFrames(task) : []).map((frame) => (
          <ConsensusCard
            key={`consensus-${task.id}-${frame ?? ""}`}
            projectId={projectId}
            task={task}
            taskRef={`${task.id}@${manifestVersion}`}
            target={section.target}
            rule={ruleOf(task, registry.annotationType(task.type))}
            opinions={opinionsOf(annotations, task.id, section.target.id, frame)}
            consensus={consensusOf(annotations, task.id, section.target.id, frame)}
            {...(frame !== undefined && { frame })}
            registry={registry}
            canReview={canReview}
            authorOf={authorOf}
            labelmaps={labelmaps}
            review={(item) => verdicts(item, task)}
            onRecorded={onRecorded}
          />
        )),
      ])}
      {pending && (
        <VerdictDialog
          pending={pending}
          taskName={taskName(pending.task)}
          reviews={reviews}
          onClose={() => setPending(null)}
          onConfirm={() => onVerdict(pending.item, pending.verdict)}
        />
      )}
    </section>
  );
}
