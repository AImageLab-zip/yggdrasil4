/**
 * Processor proposals in the task panel (spec §6, §10): what processors wrote for a task on the
 * section's target, with Accept and Reject for reviewers and, for answers a form shows, "Use
 * this answer", which makes the proposal the start of the reader's own annotation (its
 * provenance names the proposal in `derivedFrom`); for geometry tasks, a new shape of the
 * reader's, while the proposal itself is drawn dashed in the viewer until taken over (WP-60).
 *
 * Every proposal is one card, whatever the task's kind: a labelmap field adds its Show toggle,
 * segments and "Start from this" to the same card (`actions`, `details`). A proposal a reviewer
 * accepted or rejected collapses to one line ("Accepted · processor · Change"): what it offered
 * is decided, so it is no longer taken over, and Change reopens the card for another verdict (the
 * API reviews accepted and rejected annotations again).
 *
 * A proposal opens only with its processor's output signature (YGG1 1.1 §6.2): one that does not
 * decrypt or verify (written by the server, say) is shown as such and cannot be accepted.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, Button } from "@yggdrasil/ui";
import { Cpu, Crosshair } from "lucide-react";
import { type ReactNode, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { useProposerName } from "../processors/names.tsx";
import type { OpenedAnnotation } from "./api.ts";
import {
  type OnVerdict,
  type PendingVerdict,
  VerdictDialog,
  VerdictState,
} from "./ReviewSection.tsx";
import type { ReviewDrafts } from "./reviews.ts";
import { statusMessages, statusTones } from "./status.ts";

const messages = defineMessages({
  title: { id: "proposals.title", defaultMessage: "Processor proposals" },
  adopt: { id: "proposals.adopt", defaultMessage: "Use this answer" },
  show: { id: "proposals.show", defaultMessage: "Show in the view" },
  taken: { id: "proposals.taken", defaultMessage: "Taken over as one of your shapes." },
  accept: { id: "proposals.accept", defaultMessage: "Accept" },
  reject: { id: "proposals.reject", defaultMessage: "Reject" },
  change: { id: "proposals.change", defaultMessage: "Change" },
  close: { id: "proposals.close", defaultMessage: "Close" },
  unreadable: {
    id: "proposals.unreadable",
    defaultMessage:
      "This proposal cannot be decrypted or verified as its processor's, so it cannot be accepted.",
  },
});

/** Where a proposal's controls go: its open card, or the line of a decided one. */
export interface ProposalPlace {
  /** Accepted or rejected: what it offered is no longer taken over. */
  readonly decided: boolean;
  /** Shown as one line. */
  readonly collapsed: boolean;
}

export interface ProposalsProps {
  task: Task;
  proposals: readonly OpenedAnnotation[];
  registry: PluginRegistry;
  /** Show each proposal's body, read-only, with "Use this answer". */
  withBodies: boolean;
  canReview: boolean;
  canWrite: boolean;
  taskName: string;
  onAdopt: (proposal: OpenedAnnotation) => void;
  onVerdict: OnVerdict;
  reviews: ReviewDrafts;
  /** Proposals the reader already took over (geometry: one shape each). */
  taken?: ReadonlySet<string>;
  /** Brings a proposal on screen (geometry: its slice; WP-106). */
  onShow?: (proposal: OpenedAnnotation) => void;
  /** More of a proposal's controls (labelmaps: Show, Start from this), in its card or its line. */
  actions?: (proposal: OpenedAnnotation, place: ProposalPlace) => ReactNode;
  /** More of what a proposal holds (labelmaps: its segments), in its open card. */
  details?: (proposal: OpenedAnnotation) => ReactNode;
}

/** Processor-written annotations of a task on one target. */
export function processorProposals(
  annotations: readonly OpenedAnnotation[],
  taskId: string,
  targetId: string,
): OpenedAnnotation[] {
  return annotations.filter(
    ({ row }) =>
      row.deletedAt === null &&
      row.target.id === targetId &&
      row.task.split("@")[0] === taskId &&
      row.provenance.actor.kind === "processor",
  );
}

/** A reviewer accepted or rejected the proposal. */
export const isDecided = (item: OpenedAnnotation): boolean =>
  item.row.status === "accepted" || item.row.status === "rejected";

export function Proposals({
  task,
  proposals,
  registry,
  withBodies,
  canReview,
  canWrite,
  taskName,
  onAdopt,
  onVerdict,
  reviews,
  taken,
  onShow,
  actions,
  details,
}: ProposalsProps) {
  const intl = useIntl();
  const [pending, setPending] = useState<PendingVerdict | null>(null);
  /** Decided proposals reopened with Change. */
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  const proposer = useProposerName();
  if (proposals.length === 0) return null;
  const reopen = (id: string, open: boolean) =>
    setReopened((ids) => {
      const next = new Set(ids);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <section className="flex flex-col gap-1.5" data-guide="proposals">
      <h4 className="flex items-center gap-1 text-xs font-semibold">
        <Cpu aria-hidden className="size-3.5" />
        <FormattedMessage {...messages.title} />
      </h4>
      <ul className="flex flex-col gap-2">
        {proposals.map((item) => {
          const actor = item.row.provenance.actor;
          const id = item.row.id;
          const decided = isDecided(item);
          const author = (
            <span className="min-w-0 flex-1 truncate" data-guide="proposal-author">
              {actor.kind === "processor" ? proposer(item) : null}
            </span>
          );
          const status = (
            <Badge tone={statusTones[item.row.status]} data-guide="proposal-status">
              {intl.formatMessage(statusMessages[item.row.status])}
            </Badge>
          );
          if (decided && !reopened.has(id)) {
            return (
              <li
                key={id}
                className="flex flex-wrap items-center gap-2 rounded-control border border-line px-2 py-1 text-sm"
                data-guide="proposal"
                data-proposal={id}
                data-status={item.row.status}
                data-collapsed
              >
                {status}
                <span aria-hidden className="text-fg-muted">
                  ·
                </span>
                {author}
                {actions?.(item, { decided: true, collapsed: true })}
                {canReview && (
                  <Button
                    variant="ghost"
                    onPress={() => reopen(id, true)}
                    data-guide="proposal-change"
                  >
                    <FormattedMessage {...messages.change} />
                  </Button>
                )}
                <div className="basis-full empty:hidden">
                  <VerdictState reviews={reviews} id={id} />
                </div>
              </li>
            );
          }
          return (
            <li
              key={id}
              className="flex flex-col gap-2 rounded-control border border-line p-2"
              data-guide="proposal"
              data-proposal={id}
              data-status={item.row.status}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {author}
                {status}
              </div>
              {item.body === undefined ? (
                <p className="text-sm text-error-fg" data-guide="proposal-unverifiable">
                  <FormattedMessage {...messages.unreadable} />
                </p>
              ) : (
                withBodies && (
                  <FieldRenderer
                    fields={[{ ...task, showIf: undefined, required: false }]}
                    values={{ [task.id]: item.body }}
                    onChange={() => {}}
                    registry={registry}
                    disabled
                    density="compact"
                  />
                )
              )}
              {details?.(item)}
              <VerdictState reviews={reviews} id={id} />
              {taken?.has(id) && (
                <p className="text-xs text-fg-muted" data-guide="proposal-taken">
                  <FormattedMessage {...messages.taken} />
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {onShow && item.body !== undefined && (
                  <Button onPress={() => onShow(item)} data-guide="proposal-show">
                    <Crosshair aria-hidden />
                    <FormattedMessage {...messages.show} />
                  </Button>
                )}
                {actions?.(item, { decided, collapsed: false })}
                {withBodies && canWrite && !decided && (
                  <Button
                    isDisabled={item.body === undefined || taken?.has(id)}
                    onPress={() => onAdopt(item)}
                    data-guide="proposal-adopt"
                  >
                    <FormattedMessage {...messages.adopt} />
                  </Button>
                )}
                {canReview && (
                  <>
                    <Button
                      variant="primary"
                      isDisabled={item.row.status === "accepted" || item.body === undefined}
                      onPress={() => setPending({ item, task, verdict: "accepted" })}
                      data-guide="proposal-accept"
                    >
                      <FormattedMessage {...messages.accept} />
                    </Button>
                    <Button
                      isDisabled={item.row.status === "rejected"}
                      onPress={() => setPending({ item, task, verdict: "rejected" })}
                      data-guide="proposal-reject"
                    >
                      <FormattedMessage {...messages.reject} />
                    </Button>
                  </>
                )}
                {decided && (
                  <Button
                    variant="ghost"
                    onPress={() => reopen(id, false)}
                    data-guide="proposal-close"
                  >
                    <FormattedMessage {...messages.close} />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {pending && (
        <VerdictDialog
          pending={pending}
          taskName={taskName}
          reviews={reviews}
          onClose={() => setPending(null)}
          onConfirm={async () => {
            const sent = await onVerdict(pending.item, pending.verdict);
            // The new verdict folds the card again.
            reopen(pending.item.row.id, false);
            return sent;
          }}
        />
      )}
    </section>
  );
}
