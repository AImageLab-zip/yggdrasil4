/**
 * Review mode (spec §6 lifecycle): the submitted, proposed and reviewed annotations of one target,
 * each with its body read-only, its review, and Accept and Reject. A reason is optional and is
 * encrypted (`audit-reason`) before it leaves the page.
 */
import { useQuery } from "@tanstack/react-query";
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, Button, Dialog, EmptyState, Modal, TextArea, ToggleButton } from "@yggdrasil/ui";
import { type ReactNode, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { asText, openedQuery } from "../projects/data.ts";
import type { OpenedAnnotation } from "./api.ts";
import type { WorkspaceLabelmaps } from "./labelmaps.ts";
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
});

const readerLabel = defineMessage<{ n: number }>({
  id: "review.reader",
  defaultMessage: "Reader {n}",
});
export const processorLabel = defineMessage<{ id: string; version: string }>({
  id: "review.processor",
  defaultMessage: "Processor {id} {version}",
});
const verdictTitle = defineMessage<{ verdict: string; task: string }>({
  id: "review.verdictTitle",
  defaultMessage: "{verdict}: {task}",
});

/** Statuses a reviewer acts on: everything but drafts. */
const REVIEWABLE = new Set(["submitted", "proposal", "accepted", "rejected"]);

export type Verdict = "accepted" | "rejected";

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
  onVerdict: (item: OpenedAnnotation, verdict: Verdict, reason: string) => Promise<void>;
  /** Labelmap tasks, whose masks the reviewer shows in the viewer. */
  labelmaps?: WorkspaceLabelmaps;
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
  onClose,
  onConfirm,
}: {
  pending: PendingVerdict;
  taskName: string;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const intl = useIntl();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verdict = intl.formatMessage(
    pending.verdict === "accepted" ? messages.accept : messages.reject,
  );
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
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
          onChange={setReason}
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
  labelmaps,
}: ReviewSectionProps) {
  const intl = useIntl();
  const [pending, setPending] = useState<PendingVerdict | null>(null);
  const items = section.tasks.flatMap((task) =>
    annotations
      .filter(
        ({ row }) =>
          row.target.id === section.target.id &&
          row.task.split("@")[0] === task.id &&
          REVIEWABLE.has(row.status),
      )
      .map((item) => ({ item, task })),
  );

  const author = ({ row }: OpenedAnnotation): string => {
    const actor = row.provenance.actor;
    if (actor.kind === "processor") {
      return intl.formatMessage(processorLabel, { id: actor.id, version: actor.version });
    }
    if (actor.id === userId) return intl.formatMessage(messages.you);
    return (
      emails.get(actor.id) ?? intl.formatMessage(readerLabel, { n: readers.get(actor.id) ?? 0 })
    );
  };

  return (
    <section
      className="flex flex-col gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0"
      data-guide={`review-section-${section.level}`}
    >
      <h3 className="text-sm font-semibold">{heading}</h3>
      {items.length === 0 && (
        <EmptyState
          size="compact"
          title={<FormattedMessage {...messages.nothing} />}
          description={<FormattedMessage {...messages.nothingNext} />}
          data-guide="review-empty"
        />
      )}
      {items.map(({ item, task }) => (
        <article
          key={item.row.id}
          className="flex flex-col gap-2 rounded-control border border-line p-2"
          data-guide="review-item"
        >
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{taskName(task)}</span>
            <span className="text-fg-muted">·</span>
            <span className="min-w-0 truncate" data-guide="review-author">
              {author(item)}
            </span>
            <Badge tone={statusTones[item.row.status]} data-guide="annotation-status">
              {intl.formatMessage(statusMessages[item.row.status])}
            </Badge>
          </div>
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
              isDisabled={labelmaps.geometry === null}
              className="self-start px-2 text-xs"
              data-guide="review-show-mask"
            >
              <FormattedMessage {...messages.showMask} />
            </ToggleButton>
          )}
          <ExistingReason projectId={projectId} item={item} />
          {canReview && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                isDisabled={item.row.status === "accepted" || item.body === undefined}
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
        </article>
      ))}
      {pending && (
        <VerdictDialog
          pending={pending}
          taskName={taskName(pending.task)}
          onClose={() => setPending(null)}
          onConfirm={(reason) => onVerdict(pending.item, pending.verdict, reason)}
        />
      )}
    </section>
  );
}
