/**
 * The members step's preview of split tasks (spec §6, §11 step 7): for each task of the draft
 * with a `split`, the share of the items each of its annotators would read (and, with assigned
 * correctors, correct) and the agreement statistics the design allows. The server computes the actual split once items exist; the
 * Members page lists it.
 */
import { useQuery } from "@tanstack/react-query";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { assignmentsQuery } from "../annotate/Assignments.tsx";
import { type PoolMember, type SplitStatistic, splitPreview } from "../annotate/split.ts";
import { type Member, membersQuery } from "../projects/members.ts";
import { useText } from "./items.tsx";
import { parseManifest } from "./manifest.ts";
import type { DraftTask } from "./model.ts";
import type { WizardState } from "./parts.tsx";

const messages = defineMessages({
  title: { id: "wizard.split.title", defaultMessage: "How items are split" },
  intro: {
    id: "wizard.split.intro",
    defaultMessage:
      "Expected shares once annotators join; items nobody started are rebalanced when annotators come or go.",
  },
  noPool: {
    id: "wizard.split.noPool",
    defaultMessage:
      "No annotator yet: invite annotators, or assign them once the task is published.",
  },
  noStatistics: {
    id: "wizard.split.noStatistics",
    defaultMessage: "No agreement statistics: every item has one reader.",
  },
});

const shareMessage = defineMessage<{ email: string; share: number }>({
  id: "wizard.split.share",
  defaultMessage: "{email}: {share, number, ::percent} of the items",
});

const siteShareMessage = defineMessage<{ email: string; share: number }>({
  id: "wizard.split.siteShare",
  defaultMessage: "{email}: {share, number, ::percent} of their site's items",
});

const correctorShareMessage = defineMessage<{ email: string; share: number }>({
  id: "wizard.split.correctorShare",
  defaultMessage: "{email}: corrects {share, number, ::percent} of the items",
});

const multiReadMessage = defineMessage<{ share: number }>({
  id: "wizard.split.multiRead",
  defaultMessage: "{share, number, ::percent} of the items have two readers or more.",
});

const statisticsMessage = defineMessage<{ list: string }>({
  id: "wizard.split.statistics",
  defaultMessage: "Agreement between annotators: {list}.",
});

const statisticMessages: Readonly<Record<SplitStatistic, MessageDescriptor>> = defineMessages({
  cohen: { id: "wizard.split.stat.cohen", defaultMessage: "Cohen's kappa per pair" },
  fleiss: { id: "wizard.split.stat.fleiss", defaultMessage: "Fleiss' kappa" },
  krippendorff: { id: "wizard.split.stat.krippendorff", defaultMessage: "Krippendorff's alpha" },
  "icc-two-way": { id: "wizard.split.stat.iccTwoWay", defaultMessage: "ICC(2,1)" },
  "icc-one-way": { id: "wizard.split.stat.iccOneWay", defaultMessage: "ICC(1,1)" },
  pairwise: {
    id: "wizard.split.stat.pairwise",
    defaultMessage: "Dice, IoU and distances per pair of shapes and masks",
  },
});

/** A task's annotators: its assignees, else the members with the annotator role. */
function poolOf(
  task: DraftTask,
  members: readonly Member[],
  assigned: readonly string[] | undefined,
): Member[] {
  const current = members.filter((member) => member.state !== "removed");
  if (task.assignment === "assigned") {
    const chosen = new Set(assigned ?? []);
    return current.filter((member) => chosen.has(member.userId));
  }
  return current.filter((member) => member.role === "annotator");
}

function TaskPreview({
  task,
  members,
  assigned,
}: {
  task: DraftTask;
  members: readonly Member[];
  assigned: readonly string[] | undefined;
}) {
  const intl = useIntl();
  const text = useText();
  const split = task.split;
  if (!split) return null;
  const pool = poolOf(task, members, assigned);
  const preview = splitPreview(
    split,
    task.readers ?? 1,
    pool.map((member): PoolMember => ({ userId: member.userId, siteId: member.siteId })),
  );
  const share = split.design === "site" ? siteShareMessage : shareMessage;
  return (
    <div className="flex flex-col gap-1" data-guide="split-task" data-task={task.id}>
      <h3 className="text-sm font-medium">{text(task.name) || task.id}</h3>
      {pool.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noPool} />
        </p>
      ) : (
        <>
          <ul className="text-sm">
            {pool.map((member) => (
              <li key={member.userId}>
                {intl.formatMessage(share, {
                  email: member.email,
                  share: preview.shares.get(member.userId) ?? 0,
                })}
              </li>
            ))}
          </ul>
          {preview.correctorShares.size > 0 && (
            <ul className="text-sm" data-guide="split-correctors">
              {pool.map((member) => (
                <li key={member.userId}>
                  {intl.formatMessage(correctorShareMessage, {
                    email: member.email,
                    share: preview.correctorShares.get(member.userId) ?? 0,
                  })}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-fg-muted">
            {preview.statistics.length === 0 ? (
              <FormattedMessage {...messages.noStatistics} />
            ) : (
              <>
                {intl.formatMessage(multiReadMessage, { share: preview.multiRead })}{" "}
                {intl.formatMessage(statisticsMessage, {
                  list: intl.formatList(
                    preview.statistics.map((id) => intl.formatMessage(statisticMessages[id])),
                  ),
                })}
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}

/** The draft's split tasks; nothing when it has none. */
export function SplitPreview({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const { project } = wizard;
  const members = useQuery(membersQuery(project.id));
  const published = (project.manifestVersion ?? 0) > 0;
  const assignments = useQuery({ ...assignmentsQuery(project.id), enabled: published });
  const manifest = parseManifest(wizard.text);
  const tasks = (Array.isArray(manifest?.tasks) ? (manifest.tasks as DraftTask[]) : []).filter(
    (task) => task.split && task.level !== "region",
  );
  if (tasks.length === 0 || !members.data) return null;
  const byTask = new Map((assignments.data ?? []).map((entry) => [entry.task, entry.userIds]));
  return (
    <section className="flex flex-col gap-3" data-guide="split-preview">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">{intl.formatMessage(messages.title)}</h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {tasks.map((task) => (
        <TaskPreview
          key={task.id}
          task={task}
          members={members.data}
          assigned={byTask.get(task.id)}
        />
      ))}
    </section>
  );
}
