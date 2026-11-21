/**
 * What a reader corrects, in the task panel (spec §6, §10): processors' proposals for a task on
 * the section's target and, in a task's correction stage, the readers' submitted annotations of
 * it. For answers a form shows, "Use" makes one the start of the reader's own
 * annotation (its provenance names it in `derivedFrom`; kept unchanged, it confirms it); for
 * geometry tasks, a new shape of the reader's, while the proposal itself is drawn dashed in the
 * viewer until taken over.
 *
 * Every source is one card, whatever the task's kind: a labelmap field adds its Show toggle,
 * segments and "Use" to the same card (`actions`, `details`).
 *
 * A proposal opens only with its processor's output signature (YGG1 1.1 §6.2), a reader's
 * annotation with its author's signature: one that does not decrypt or verify is shown as such
 * and cannot be taken over.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Button } from "@yggdrasil/ui";
import { Cpu, Crosshair, PencilLine, Sparkles, Undo2, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { useProposerName } from "../processors/names.tsx";
import { AuthorBadge, PublishedBadge } from "./Authorship.tsx";
import { authorUnverified, type ItemStage, type OpenedAnnotation } from "./api.ts";
import { setDismissed, useDismissedProposals } from "./dismissed.ts";
import { PanelSection } from "./PanelSection.tsx";

const messages = defineMessages({
  title: { id: "proposals.title", defaultMessage: "Processor proposals" },
  correctTitle: { id: "proposals.correctTitle", defaultMessage: "To correct" },
  correctHelp: {
    id: "proposals.correctHelp",
    defaultMessage: "Start from one and correct it.",
  },
  previewNote: {
    id: "proposals.previewNote",
    defaultMessage: "Shown once every reader submits.",
  },
  adopt: { id: "proposals.adopt", defaultMessage: "Use" },
  show: { id: "proposals.show", defaultMessage: "Show" },
  taken: { id: "proposals.taken", defaultMessage: "Added to your shapes." },
  dismiss: { id: "proposals.dismiss", defaultMessage: "Dismiss" },
  restore: { id: "proposals.restore", defaultMessage: "Bring back" },
  unreadable: {
    id: "proposals.unreadable",
    defaultMessage: "Cannot be verified: not usable.",
  },
});

const dismissedMessage = defineMessage<{ count: number }>({
  id: "proposals.dismissed",
  defaultMessage: "{count, plural, one {# dismissed} other {# dismissed}}: show",
});

const hideDismissedMessage = defineMessage<{ count: number }>({
  id: "proposals.hideDismissed",
  defaultMessage: "{count, plural, one {Hide the dismissed one} other {Hide the # dismissed}}",
});

const readerLabel = defineMessage<{ n: number }>({
  id: "proposals.reader",
  defaultMessage: "Reader {n}",
});

export interface ProposalsProps {
  task: Task;
  proposals: readonly OpenedAnnotation[];
  registry: PluginRegistry;
  /** Show each source's body, read-only, with "Use". */
  withBodies: boolean;
  canWrite: boolean;
  onAdopt: (proposal: OpenedAnnotation) => void;
  /** The readers' annotations of a correction stage, rather than processors' proposals. */
  correcting?: boolean;
  /** Proposals the reader already took over (geometry: one shape each). */
  taken?: ReadonlySet<string>;
  /** Brings a proposal on screen (geometry: its slice). */
  onShow?: (proposal: OpenedAnnotation) => void;
  /** More of a source's controls (labelmaps: Show, Use), in its card. */
  actions?: (proposal: OpenedAnnotation) => ReactNode;
  /** More of what a source holds (labelmaps: its segments), in its card. */
  details?: (proposal: OpenedAnnotation) => ReactNode;
  /** Annotation mode's panel: a section of compact cards, edge to edge with the others. */
  compact?: boolean;
}

/**
 * Processor-written annotations of a task on one target, still proposals; with `frame`, those of
 * that video frame only (a propagation writes a mask per frame).
 */
export function processorProposals(
  annotations: readonly OpenedAnnotation[],
  taskId: string,
  targetId: string,
  frame?: number,
): OpenedAnnotation[] {
  return annotations.filter(
    ({ row }) =>
      row.deletedAt === null &&
      row.target.id === targetId &&
      row.task.split("@")[0] === taskId &&
      (frame === undefined || row.frame === frame) &&
      row.provenance.actor.kind === "processor",
  );
}

/**
 * A video frame proposal's companions: the masks the same job (one propagation) wrote of the
 * same task and target, one per frame (the newest, should a job have written two), readable
 * ones only, in frame order. `proposal` itself is among them.
 */
export function jobFrames(
  annotations: readonly OpenedAnnotation[],
  proposal: OpenedAnnotation,
): OpenedAnnotation[] {
  const { row } = proposal;
  const job = row.provenance.job;
  if (row.provenance.actor.kind !== "processor" || !job || typeof row.frame !== "number") {
    return [];
  }
  const byFrame = new Map<number, OpenedAnnotation>();
  for (const item of processorProposals(annotations, row.task.split("@")[0] ?? "", row.target.id)) {
    const frame = item.row.frame;
    if (item.row.provenance.job !== job || typeof frame !== "number") continue;
    if (item.body === undefined) continue;
    const held = byFrame.get(frame);
    // UUIDv7: the later ID is the later annotation.
    if (!held || held.row.id < item.row.id) byFrame.set(frame, item);
  }
  return [...byFrame].sort(([a], [b]) => a - b).map(([, item]) => item);
}

/**
 * The readers' submitted annotations of `task` on `targetId` that `userId` corrects (spec §6):
 * none unless the task has a correction stage, the reader holds no reading of their own there
 * (readers read, the others correct) and every reader the task asks for has submitted. A task
 * with a split asks the server (`stage`, `itemStagesQuery`): none until it answers, none when
 * its split makes the reader no corrector of the item, and the item's own readers to wait for.
 * The server shows them only then, and refuses a correction otherwise.
 */
export function correctable(
  annotations: readonly OpenedAnnotation[],
  task: Task,
  targetId: string,
  userId: string,
  frame?: number,
  stage?: ItemStage,
): OpenedAnnotation[] {
  if (!task.correction) return [];
  if (task.split && (stage === undefined || !stage.corrects || stage.readers === 0)) return [];
  const here = annotations.filter(
    ({ row }) =>
      row.deletedAt === null &&
      row.target.id === targetId &&
      row.task.split("@")[0] === task.id &&
      (frame === undefined || row.frame === frame) &&
      row.provenance.actor.kind === "user" &&
      !row.consensus &&
      !row.correction &&
      !row.reference,
  );
  if (here.some(({ row }) => row.provenance.actor.id === userId)) return [];
  const readings = here.filter(({ row }) => row.status === "submitted");
  const readers = new Set(readings.map(({ row }) => row.provenance.actor.id));
  const needed = task.split && stage ? stage.readers : (task.readers ?? 1);
  return readers.size >= needed ? readings : [];
}

export function Proposals({
  task,
  proposals: all,
  registry,
  withBodies,
  canWrite,
  onAdopt,
  correcting = false,
  taken,
  onShow,
  actions,
  details,
  compact = false,
}: ProposalsProps) {
  const intl = useIntl();
  const proposer = useProposerName();
  const dismissed = useDismissedProposals();
  const [showDismissed, setShowDismissed] = useState(false);
  // A reader's corrections are never dismissed: only processors' proposals.
  const hidden = correcting ? [] : all.filter(({ row }) => dismissed.has(row.id));
  const proposals = showDismissed ? all : all.filter((item) => !hidden.includes(item));
  if (all.length === 0) return null;
  /** Dismiss (or bring back) a processor's proposal, on this device. */
  const dismiss = (item: OpenedAnnotation) =>
    correcting ? null : dismissed.has(item.row.id) ? (
      <Button
        variant="ghost"
        onPress={() => setDismissed(item.row.id, false)}
        data-guide="proposal-restore"
      >
        <Undo2 aria-hidden />
        <FormattedMessage {...messages.restore} />
      </Button>
    ) : (
      <Button
        variant="ghost"
        onPress={() => setDismissed(item.row.id, true)}
        data-guide="proposal-dismiss"
      >
        <X aria-hidden />
        <FormattedMessage {...messages.dismiss} />
      </Button>
    );
  const dismissedLine = hidden.length > 0 && (
    <button
      type="button"
      onClick={() => setShowDismissed((shown) => !shown)}
      aria-expanded={showDismissed}
      className="self-start rounded-control text-xs text-fg-muted underline underline-offset-2 outline-none hover:text-fg focus-visible:focus-ring"
      data-guide="proposals-dismissed"
    >
      {intl.formatMessage(showDismissed ? hideDismissedMessage : dismissedMessage, {
        count: hidden.length,
      })}
    </button>
  );
  if (compact) {
    return (
      <PanelSection
        title={intl.formatMessage(correcting ? messages.correctTitle : messages.title)}
        icon={correcting ? PencilLine : Sparkles}
        className="pb-3"
        data-guide={correcting ? "corrections" : "proposals"}
      >
        <ul className="flex flex-col gap-2 px-3">
          {proposals.map((item, index) => {
            const id = item.row.id;
            const unreadable = item.body === undefined || (correcting && authorUnverified(item));
            const author = correcting
              ? intl.formatMessage(readerLabel, { n: index + 1 })
              : proposer(item);
            return (
              <li
                key={id}
                className="flex flex-col gap-2 rounded-panel border border-line-strong/50 bg-bark-950/50 py-2 ps-2.5 pe-2"
                data-guide="proposal"
                data-proposal={id}
              >
                <div className="flex min-w-0 items-center gap-2 text-[0.8125rem] whitespace-nowrap">
                  {correcting ? (
                    <PencilLine aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
                  ) : (
                    <Cpu aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
                  )}
                  <span
                    className="min-w-0 flex-1 truncate font-medium"
                    title={author}
                    data-guide="proposal-author"
                  >
                    {author}
                  </span>
                  {correcting && <AuthorBadge item={item} />}
                  <PublishedBadge item={item} />
                </div>
                {unreadable ? (
                  <p className="truncate text-xs text-error-fg" data-guide="proposal-unverifiable">
                    <FormattedMessage {...messages.unreadable} />
                  </p>
                ) : (
                  withBodies && (
                    <FieldRenderer
                      fields={[{ ...task, showIf: undefined, required: false }]}
                      values={{ [task.id]: item.body }}
                      onChange={() => {}}
                      registry={registry}
                      // One line: the proposed answer as text, not a second copy of the question.
                      asText
                      hiddenLabels
                      density="compact"
                    />
                  )
                )}
                {details?.(item)}
                {taken?.has(id) && (
                  <p className="truncate text-xs text-fg-muted" data-guide="proposal-taken">
                    <FormattedMessage {...messages.taken} />
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-1.5 empty:hidden [&_button]:h-7 [&_button]:px-2.5 [&_button]:text-xs">
                  {onShow && item.body !== undefined && (
                    <Button onPress={() => onShow(item)} data-guide="proposal-show">
                      <Crosshair aria-hidden />
                      <FormattedMessage {...messages.show} />
                    </Button>
                  )}
                  {actions?.(item)}
                  {dismiss(item)}
                  {withBodies && canWrite && (
                    <Button
                      variant="primary"
                      isDisabled={unreadable || taken?.has(id)}
                      onPress={() => onAdopt(item)}
                      data-guide="proposal-adopt"
                    >
                      <FormattedMessage {...messages.adopt} />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {dismissedLine && <div className="flex px-3 pt-2">{dismissedLine}</div>}
      </PanelSection>
    );
  }
  return (
    <section
      className="flex flex-col gap-1.5"
      data-guide={correcting ? "corrections" : "proposals"}
    >
      <h4 className="flex items-center gap-1 text-xs font-semibold">
        {correcting ? (
          <PencilLine aria-hidden className="size-3.5" />
        ) : (
          <Cpu aria-hidden className="size-3.5" />
        )}
        <FormattedMessage {...(correcting ? messages.correctTitle : messages.title)} />
      </h4>
      {correcting && canWrite && (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.correctHelp} />
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {proposals.map((item, index) => {
          const id = item.row.id;
          return (
            <li
              key={id}
              className="flex flex-col gap-2 rounded-control border border-line p-2"
              data-guide="proposal"
              data-proposal={id}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate" data-guide="proposal-author">
                  {correcting ? intl.formatMessage(readerLabel, { n: index + 1 }) : proposer(item)}
                </span>
                {correcting && <AuthorBadge item={item} />}
                <PublishedBadge item={item} />
              </div>
              {item.body === undefined || (correcting && authorUnverified(item)) ? (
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
                    asText
                    hiddenLabels
                    density="compact"
                  />
                )
              )}
              {details?.(item)}
              {taken?.has(id) && (
                <p className="text-xs text-fg-muted" data-guide="proposal-taken">
                  <FormattedMessage {...messages.taken} />
                </p>
              )}
              <div className="flex flex-wrap gap-2 empty:hidden">
                {onShow && item.body !== undefined && (
                  <Button onPress={() => onShow(item)} data-guide="proposal-show">
                    <Crosshair aria-hidden />
                    <FormattedMessage {...messages.show} />
                  </Button>
                )}
                {actions?.(item)}
                {dismiss(item)}
                {withBodies && canWrite && (
                  <Button
                    isDisabled={
                      item.body === undefined ||
                      taken?.has(id) ||
                      (correcting && authorUnverified(item))
                    }
                    onPress={() => onAdopt(item)}
                    data-guide="proposal-adopt"
                  >
                    <FormattedMessage {...messages.adopt} />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {dismissedLine}
    </section>
  );
}

/**
 * The wizard's preview of a correction stage (spec §11): the card list a corrector finds under the
 * task, with one placeholder per reader, nothing to take over.
 */
export function CorrectionPreview({ readers }: { readers: number }) {
  const intl = useIntl();
  return (
    <section className="flex flex-col gap-1.5" data-guide="corrections-preview">
      <h4 className="flex items-center gap-1 text-xs font-semibold">
        <PencilLine aria-hidden className="size-3.5" />
        <FormattedMessage {...messages.correctTitle} />
      </h4>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.previewNote} />
      </p>
      <ul className="flex flex-col gap-2">
        {Array.from({ length: readers }, (_, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, one per reader
            key={index}
            className="rounded-control border border-line p-2 text-sm"
          >
            {intl.formatMessage(readerLabel, { n: index + 1 })}
          </li>
        ))}
      </ul>
    </section>
  );
}
