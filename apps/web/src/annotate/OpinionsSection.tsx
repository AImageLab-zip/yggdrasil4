/**
 * Opinions mode (spec §6): the submitted annotations, proposals and corrections of one target,
 * each with its body read-only and its author. A shape's or mask's region-level answers are
 * listed under it.
 *
 * A task with several readers lists each reader's opinion with that reader's colour (the
 * one the viewers draw their shapes and masks in), then its consensus (`ConsensusCard`), which
 * admins record; an annotator sees the same, read-only, once the server shows them the others'.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { Badge, EmptyState, ToggleButton } from "@yggdrasil/ui";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { useProposerName } from "../processors/names.tsx";
import { AuthorBadge, AuthorProblem, PublishedBadge } from "./Authorship.tsx";
import { type OpenedAnnotation, taskIdOf } from "./api.ts";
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
import { PublishToggle } from "./Publish.tsx";
import { statusMessages, statusTones } from "./status.ts";
import type { Section } from "./tasks.ts";

const messages = defineMessages({
  nothing: { id: "review.nothing", defaultMessage: "Nothing yet" },
  nothingNext: {
    id: "review.nothingNext",
    defaultMessage: "Readers' answers and processor proposals appear here.",
  },
  you: { id: "review.you", defaultMessage: "You" },
  correction: { id: "review.correction", defaultMessage: "Correction" },
  reference: { id: "review.reference", defaultMessage: "Known answer" },
  unreadable: {
    id: "review.unreadable",
    defaultMessage: "Cannot be decrypted or verified.",
  },
  showMask: { id: "review.showMask", defaultMessage: "Show in the viewer" },
  regions: { id: "review.regions", defaultMessage: "Region tasks" },
  gone: { id: "review.gone", defaultMessage: "a deleted annotation" },
});

const readerLabel = defineMessage<{ n: number }>({
  id: "review.reader",
  defaultMessage: "Reader {n}",
});

/** Statuses shown: everything but drafts. */
const SHOWN = new Set(["submitted", "proposal"]);

export interface OpinionsSectionProps {
  projectId: string;
  section: Section;
  heading: ReactNode;
  annotations: readonly OpenedAnnotation[];
  registry: PluginRegistry;
  userId: string;
  /** Account emails by user ID, when the member may list members. */
  emails: ReadonlyMap<string, string>;
  /** Names of authors without an email, stable across the panel. */
  readers: ReadonlyMap<string, number>;
  /** The member records a consensus (`annotations.consensus`: admins). */
  canDecide: boolean;
  /** The member publishes annotations to a demo project's visitors (an open project's admins). */
  canPublish?: boolean;
  taskName: (task: Task) => string;
  /** Labelmap tasks, whose masks the member shows in the viewer. */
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

/** The annotations shown of `tasks` on `targetId`, task by task in their order. */
function shownOf(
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
          SHOWN.has(row.status) &&
          !isConsensus(row),
      )
      .map((item) => ({ item, task })),
  );
}

export function OpinionsSection({
  projectId,
  section,
  heading,
  annotations,
  registry,
  userId,
  emails,
  readers,
  canDecide,
  canPublish = false,
  taskName,
  labelmaps,
  regionTasks = () => [],
  manifestVersion,
  onRecorded = () => {},
}: OpinionsSectionProps) {
  const intl = useIntl();
  const items = shownOf(annotations, section.tasks, section.target.id);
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
   * The frames a task's consensus is computed on, for masks of video frames: those with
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

  /** The frames whose card shows: members who do not record one see a recorded one only. */
  const cardFrames = (task: Task): (number | undefined)[] =>
    consensusFrames(task).filter(
      (frame) =>
        canDecide || consensusOf(annotations, task.id, section.target.id, frame) !== undefined,
    );
  const cardsShown = consensusTasks.some((task) => cardFrames(task).length > 0);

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

  const article = (item: OpenedAnnotation, task: Task, region?: boolean): ReactNode => {
    // The answers of the region-level tasks on this shape or mask.
    const regions = region ? [] : shownOf(annotations, regionTasks(task.id), item.row.id);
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
          {item.row.correction && (
            <Badge tone="ok" data-guide="annotation-correction">
              {intl.formatMessage(messages.correction)}
            </Badge>
          )}
          {item.row.reference && (
            <Badge tone="info" data-guide="annotation-known-answer">
              {intl.formatMessage(messages.reference)}
            </Badge>
          )}
          <AuthorBadge item={item} />
          <PublishedBadge item={item} />
          {canPublish && <PublishToggle projectId={projectId} item={item} />}
        </div>
        <AuthorProblem item={item} />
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
            // One line: the answer as text, under the card's task name.
            asText
            hiddenLabels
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
        {canDecide && !region && !item.row.correction && consensusTasks.includes(task) && (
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
      {items.length === 0 && !cardsShown && (
        <EmptyState
          size="compact"
          title={<FormattedMessage {...messages.nothing} />}
          description={<FormattedMessage {...messages.nothingNext} />}
          data-guide="review-empty"
        />
      )}
      {section.tasks.map((task) => [
        ...items.filter((entry) => entry.task === task).map(({ item }) => article(item, task)),
        ...(consensusTasks.includes(task) ? consensusFrames(task) : [])
          // Members who do not record one see a consensus once it is recorded.
          .filter(
            (frame) =>
              canDecide ||
              consensusOf(annotations, task.id, section.target.id, frame) !== undefined,
          )
          .map((frame) => (
            <ConsensusCard
              taskName={taskName(task)}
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
              canDecide={canDecide}
              authorOf={authorOf}
              labelmaps={labelmaps}
              onRecorded={onRecorded}
            />
          )),
      ])}
    </section>
  );
}
