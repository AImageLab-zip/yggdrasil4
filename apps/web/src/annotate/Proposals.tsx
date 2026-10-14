/**
 * Processor proposals in the task panel (spec §6, §10): what processors wrote for a task on the
 * section's target, with Accept and Reject for reviewers and, for answers a form shows, "Use
 * this answer", which makes the proposal the start of the reader's own annotation (its
 * provenance names the proposal in `derivedFrom`); for geometry tasks, a new shape of the
 * reader's, while the proposal itself is drawn dashed in the viewer until taken over (WP-60).
 * Labelmap proposals are shown and edited by the labelmap field; this list gives them their
 * verdicts.
 *
 * A proposal opens only with its processor's output signature (YGG1 1.1 §6.2): one that does not
 * decrypt or verify (written by the server, say) is shown as such and cannot be accepted.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, Button } from "@yggdrasil/ui";
import { Cpu, Crosshair } from "lucide-react";
import { useState } from "react";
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
  unreadable: {
    id: "proposals.unreadable",
    defaultMessage:
      "This proposal cannot be decrypted or verified as its processor's, so it cannot be accepted.",
  },
});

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
}: ProposalsProps) {
  const intl = useIntl();
  const [pending, setPending] = useState<PendingVerdict | null>(null);
  const proposer = useProposerName();
  if (proposals.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5" data-guide="proposals">
      <h4 className="flex items-center gap-1 text-xs font-semibold">
        <Cpu aria-hidden className="size-3.5" />
        <FormattedMessage {...messages.title} />
      </h4>
      <ul className="flex flex-col gap-2">
        {proposals.map((item) => {
          const actor = item.row.provenance.actor;
          return (
            <li
              key={item.row.id}
              className="flex flex-col gap-2 rounded-control border border-line p-2"
              data-guide="proposal"
              data-status={item.row.status}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate" data-guide="proposal-author">
                  {actor.kind === "processor" ? proposer(item) : null}
                </span>
                <Badge tone={statusTones[item.row.status]} data-guide="proposal-status">
                  {intl.formatMessage(statusMessages[item.row.status])}
                </Badge>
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
              <VerdictState reviews={reviews} id={item.row.id} />
              {taken?.has(item.row.id) && (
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
                {withBodies && canWrite && (
                  <Button
                    isDisabled={item.body === undefined || taken?.has(item.row.id)}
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
          onConfirm={() => onVerdict(pending.item, pending.verdict)}
        />
      )}
    </section>
  );
}
