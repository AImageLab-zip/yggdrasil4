/**
 * A project's overview: the main action (open the workspace, or set the project up), the
 * annotation progress of its tasks, and a figure per page the member's role may open, from the
 * query that page reads too. The pages themselves are in the navigation rail.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { buttonClasses, cn, ProgressBar } from "@yggdrasil/ui";
import { PanelsTopLeft, Settings2 } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { exportsQuery } from "../export/api.ts";
import { processorsQuery } from "../processors/api.ts";
import { snapshotsQuery } from "../snapshots/api.ts";
import type { Project } from "./data.ts";
import { type ProjectPageKey, primaryAction } from "./home.ts";
import { usePublishedManifest } from "./manifest.ts";
import { membersQuery } from "./members.ts";
import { RoleName } from "./ProjectBadges.tsx";
import { type ProgressRow, progressQuery, progressRows } from "./progress.ts";
import { type ReaderProgress, readerProgressQuery } from "./readers.ts";

const messages = defineMessages({
  workspace: { id: "project.workspace", defaultMessage: "Open the workspace" },
  setUp: { id: "project.setUp", defaultMessage: "Set up the project" },
  setUpText: {
    id: "project.home.setUpText",
    defaultMessage: "Define tasks, sites and structure, then publish.",
  },
  progressTitle: { id: "project.home.annotationProgress", defaultMessage: "Annotation progress" },
  progressLoading: { id: "project.home.progressCounting", defaultMessage: "Counting annotations…" },
  noTasks: { id: "project.home.noTasks", defaultMessage: "The manifest has no tasks." },
  figures: { id: "project.home.pages", defaultMessage: "Project pages" },
  upload: { id: "project.upload", defaultMessage: "Upload data" },
  members: { id: "project.members", defaultMessage: "People" },
  processors: { id: "project.processors", defaultMessage: "Processors" },
  export: { id: "project.export", defaultMessage: "Releases" },
  snapshots: { id: "project.snapshots", defaultMessage: "Snapshots" },
  manifest: { id: "project.manifest", defaultMessage: "Manifest" },
  statistics: { id: "project.statistics", defaultMessage: "Statistics" },
  readers: { id: "project.home.readers", defaultMessage: "Progress by reader" },
  readersLoading: {
    id: "project.home.readersLoading",
    defaultMessage: "Counting…",
  },
  noReaders: { id: "project.home.noReaders", defaultMessage: "No annotations yet" },
  managePeople: { id: "project.home.managePeople", defaultMessage: "Manage people" },
  columnReader: { id: "project.home.columnReader", defaultMessage: "Reader" },
  columnRole: { id: "project.home.columnRole", defaultMessage: "Role" },
  columnSubmitted: { id: "project.home.columnSubmitted", defaultMessage: "Submitted" },
  columnDrafts: { id: "project.home.columnDrafts", defaultMessage: "Drafts" },
  columnProposals: { id: "project.home.columnProposals", defaultMessage: "AI proposals" },
  columnLastActive: { id: "project.home.columnLastActive", defaultMessage: "Last active" },
  you: { id: "project.home.you", defaultMessage: "You" },
  processor: { id: "project.home.processor", defaultMessage: "Processor" },
  formerMember: { id: "project.home.formerMember", defaultMessage: "Former member" },
  readersLabel: { id: "project.home.readersLabel", defaultMessage: "Progress by reader and task" },
});

const taskCell = defineMessage<{ submitted: number; drafts: number }>({
  id: "project.home.taskCell",
  defaultMessage:
    "{submitted, number} submitted{drafts, plural, =0 {} one {, # draft} other {, # drafts}}",
});

const doneOf = defineMessage<{ done: number; total: number }>({
  id: "project.home.doneOf",
  defaultMessage: "{done, number} of {total, number} done",
});

const doneOnly = defineMessage<{ done: number }>({
  id: "project.home.doneOnly",
  defaultMessage: "{done, number} done",
});

const figures = {
  patients: defineMessage<{ count: number }>({
    id: "project.home.patients",
    defaultMessage: "{count, plural, one {# patient} other {# patients}}",
  }),
  members: defineMessage<{ count: number }>({
    id: "project.home.activeMembers",
    defaultMessage: "{count, plural, one {# active member} other {# active members}}",
  }),
  processors: defineMessage<{ count: number }>({
    id: "project.home.activeProcessors",
    defaultMessage: "{count, number} active",
  }),
  exports: defineMessage<{ count: number }>({
    id: "project.home.exports",
    defaultMessage: "{count, plural, one {# export} other {# exports}}",
  }),
  moreExports: defineMessage<{ count: number }>({
    id: "project.home.moreExports",
    defaultMessage: "More than {count, number} exports",
  }),
  snapshots: defineMessage<{ count: number }>({
    id: "project.home.sealed",
    defaultMessage: "{count, number} sealed",
  }),
  version: defineMessage<{ version: number }>({
    id: "project.home.version",
    defaultMessage: "Version {version, number}",
  }),
};

const bigAction = cn(
  buttonClasses("primary"),
  "h-10 gap-2 px-5 hover:border-ash-700 hover:bg-ash-700 focus-visible:focus-ring",
);

/** A card of the overview: a titled panel whose body may scroll on its own. */
export function Card({
  title,
  action,
  children,
  className,
  guide,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  guide?: string;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4",
        className,
      )}
      data-guide={guide}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** One task's line: its name and "a of b done", over a thin bar. */
function TaskLine({ row }: { row: ProgressRow }) {
  const intl = useIntl();
  if (row.total === null) {
    return (
      <p
        className="flex justify-between gap-2 text-xs"
        data-guide="project-progress-task"
        data-task={row.id}
      >
        <span className="truncate font-medium">{row.name}</span>
        <span className="shrink-0 font-mono text-fg-muted">
          {intl.formatMessage(doneOnly, { done: row.done })}
        </span>
      </p>
    );
  }
  return (
    <ProgressBar
      label={row.name}
      showValue
      value={Math.min(row.done, row.total)}
      maxValue={Math.max(row.total, 1)}
      valueLabel={intl.formatMessage(doneOf, { done: row.done, total: row.total })}
      data-guide="project-progress-task"
      data-task={row.id}
    />
  );
}

/**
 * The tasks' progress from the server's counts, within the reader's site scope: the required
 * tasks (every task when none is), in a list that scrolls when long.
 */
export function ProgressCard({ project, className }: { project: Project; className?: string }) {
  const intl = useIntl();
  const progress = useQuery(progressQuery(project.id));
  const manifest = usePublishedManifest(project);
  let body: ReactNode;
  if (progress.isError) {
    body = (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, progress.error)}
      </p>
    );
  } else if (!progress.data) {
    body = (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.progressLoading} />
      </p>
    );
  } else {
    const rows = progressRows(progress.data.tasks, manifest);
    body =
      rows.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noTasks} />
        </p>
      ) : (
        <ul className="-me-2 grid min-h-0 gap-x-8 gap-y-3 overflow-y-auto pe-2 xl:grid-cols-2">
          {rows.map((row) => (
            <li key={row.id} className="min-w-0">
              <TaskLine row={row} />
            </li>
          ))}
        </ul>
      );
  }
  const statistics = (manifest && (project.manifestVersion ?? 0) > 0) || false;
  return (
    <Card
      title={<FormattedMessage {...messages.progressTitle} />}
      action={
        statistics && (
          <Link
            to="/projects/$projectId/statistics"
            params={{ projectId: project.id }}
            className="rounded-control text-xs text-fg-muted underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:focus-ring"
            data-guide="project-progress-statistics"
          >
            <FormattedMessage {...messages.statistics} />
          </Link>
        )
      }
      className={className}
      guide="project-progress"
    >
      {body}
    </Card>
  );
}

/** The workspace, as the project's main call to action. */
export function WorkspaceLink({ projectId }: { projectId: string }) {
  return (
    <Link
      to="/projects/$projectId/workspace"
      params={{ projectId }}
      className={bigAction}
      data-guide="project-workspace"
    >
      <PanelsTopLeft aria-hidden />
      <FormattedMessage {...messages.workspace} />
    </Link>
  );
}

/** The project's main action for the header: the workspace, or the setup wizard before data. */
export function ProjectAction({ project }: { project: Project }) {
  const action = primaryAction(project);
  if (action === "workspace") return <WorkspaceLink projectId={project.id} />;
  if (action === "setup") {
    return (
      <Link
        to="/projects/$projectId/setup"
        params={{ projectId: project.id }}
        className={bigAction}
        data-guide="project-setup"
      >
        <Settings2 aria-hidden />
        <FormattedMessage {...messages.setUp} />
      </Link>
    );
  }
  return null;
}

/** What the setup wizard is for, while the project has none of its data yet. */
export function SetUpNote({ project }: { project: Project }) {
  if (primaryAction(project) !== "setup") return null;
  return (
    <p className="text-sm text-fg-muted" data-guide="project-setup-note">
      <FormattedMessage {...messages.setUpText} />
    </p>
  );
}

function Figure({
  to,
  projectId,
  search,
  title,
  value,
  guide,
}: {
  to: LinkProps["to"];
  projectId: string;
  search?: LinkProps["search"];
  title: ReactNode;
  value: ReactNode;
  guide: string;
}) {
  return (
    <li className="min-w-0">
      <Link
        to={to}
        params={{ projectId }}
        search={search}
        className="flex h-full flex-col gap-1 rounded-panel border border-line bg-surface px-3 py-2.5 outline-none transition-colors hover:border-line-strong hover:bg-subtle focus-visible:focus-ring"
        data-guide={guide}
      >
        <span className="text-xs text-fg-muted">{title}</span>
        <span className="truncate text-base font-semibold tabular-nums">{value ?? "…"}</span>
      </Link>
    </li>
  );
}

function PatientsFigure({ project }: { project: Project }) {
  const index = useQuery({
    ...projectIndexQuery(project.id),
    enabled: !!project.membership?.permissions.includes("data.read"),
  });
  return (
    <Figure
      to="/projects/$projectId/upload"
      projectId={project.id}
      title={<FormattedMessage {...messages.upload} />}
      value={
        index.data && (
          <FormattedMessage {...figures.patients} values={{ count: index.data.patients.size }} />
        )
      }
      guide="project-figure-upload"
    />
  );
}

function MembersFigure({ project }: { project: Project }) {
  // The member list is admins' (usage.read); without it the figure stays empty.
  const members = useQuery({
    ...membersQuery(project.id),
    enabled: !!project.membership?.permissions.includes("usage.read"),
  });
  const count = members.data?.filter((member) => member.state === "active").length;
  return (
    <Figure
      to="/projects/$projectId/people"
      projectId={project.id}
      title={<FormattedMessage {...messages.members} />}
      value={count !== undefined && <FormattedMessage {...figures.members} values={{ count }} />}
      guide="project-figure-members"
    />
  );
}

function ProcessorsFigure({ projectId }: { projectId: string }) {
  const processors = useQuery(processorsQuery(projectId));
  const count = processors.data?.filter((processor) => processor.status === "active").length;
  return (
    <Figure
      to="/projects/$projectId/processors"
      projectId={projectId}
      title={<FormattedMessage {...messages.processors} />}
      value={count !== undefined && <FormattedMessage {...figures.processors} values={{ count }} />}
      guide="project-figure-processors"
    />
  );
}

function ExportsFigure({ projectId }: { projectId: string }) {
  const exports = useQuery(exportsQuery(projectId));
  const count = exports.data?.items.length ?? 0;
  return (
    <Figure
      to="/projects/$projectId/releases"
      projectId={projectId}
      title={<FormattedMessage {...messages.export} />}
      value={
        exports.data && (
          <FormattedMessage
            {...(exports.data.next ? figures.moreExports : figures.exports)}
            values={{ count }}
          />
        )
      }
      guide="project-figure-export"
    />
  );
}

function SnapshotsFigure({ projectId }: { projectId: string }) {
  const snapshots = useQuery(snapshotsQuery(projectId));
  const count = snapshots.data?.filter((row) => row.sealed !== null).length;
  return (
    <Figure
      to="/projects/$projectId/releases"
      projectId={projectId}
      search={{ view: "snapshots" }}
      title={<FormattedMessage {...messages.snapshots} />}
      value={count !== undefined && <FormattedMessage {...figures.snapshots} values={{ count }} />}
      guide="project-figure-snapshots"
    />
  );
}

/** A figure per page the member may open and that has one; nothing when there is none. */
export function ProjectFigures({
  project,
  pages,
}: {
  project: Project;
  pages: readonly ProjectPageKey[];
}) {
  const intl = useIntl();
  const shown = (page: ProjectPageKey) => pages.includes(page);
  const any = (
    ["upload", "members", "processors", "export", "snapshots", "manifest"] as const
  ).some(shown);
  if (!any) return null;
  return (
    <ul
      aria-label={intl.formatMessage(messages.figures)}
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6"
      data-guide="project-figures"
    >
      {shown("upload") && <PatientsFigure project={project} />}
      {shown("members") && <MembersFigure project={project} />}
      {shown("processors") && <ProcessorsFigure projectId={project.id} />}
      {shown("export") && <ExportsFigure projectId={project.id} />}
      {shown("snapshots") && <SnapshotsFigure projectId={project.id} />}
      {shown("manifest") && (
        <Figure
          to="/projects/$projectId/setup"
          projectId={project.id}
          search={{ step: "review" }}
          title={<FormattedMessage {...messages.manifest} />}
          value={
            <FormattedMessage
              {...figures.version}
              values={{ version: project.manifestVersion ?? 0 }}
            />
          }
          guide="project-figure-manifest"
        />
      )}
    </ul>
  );
}

const TH = "px-3 py-2 text-start font-medium whitespace-nowrap";
const TD = "px-3 py-2 whitespace-nowrap tabular-nums";

/** A reader's cell for one task: submitted, and drafts when there are any. */
function TaskCell({ reader, task }: { reader: ReaderProgress; task: string }) {
  const intl = useIntl();
  const counts = reader.tasks.get(task);
  if (!counts || counts.submitted + counts.draft + counts.proposal === 0) {
    return <span className="text-fg-muted">—</span>;
  }
  if (reader.kind === "processor")
    return <>{intl.formatNumber(counts.proposal + counts.submitted)}</>;
  return (
    <span
      title={intl.formatMessage(taskCell, { submitted: counts.submitted, drafts: counts.draft })}
    >
      {intl.formatNumber(counts.submitted)}
      {counts.draft > 0 && (
        <span className="text-fg-muted"> +{intl.formatNumber(counts.draft)}</span>
      )}
    </span>
  );
}

/**
 * Each reader's progress (members and processors): what they submitted, their drafts and AI
 * proposals, per required task and in total, and when they last annotated, from the annotations'
 * plaintext columns. For admins (it needs the member list to name people).
 */
export function ReadersCard({ project, className }: { project: Project; className?: string }) {
  const intl = useIntl();
  const readers = useQuery(readerProgressQuery(project.id));
  const members = useQuery(membersQuery(project.id));
  const processors = useQuery(processorsQuery(project.id));
  const progress = useQuery(progressQuery(project.id));
  const me = useQuery(meQuery);
  const manifest = usePublishedManifest(project);
  const tasks = progress.data ? progressRows(progress.data.tasks, manifest) : [];
  const byUser = new Map(members.data?.map((member) => [member.userId, member]));
  const byProcessor = new Map(processors.data?.map((p) => [p.id, p.processor]));
  const canManage = !!project.membership?.permissions.includes("members.manage");
  let body: ReactNode;
  if (readers.isError) {
    body = (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, readers.error)}
      </p>
    );
  } else if (!readers.data) {
    body = (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.readersLoading} />
      </p>
    );
  } else if (readers.data.length === 0) {
    body = (
      <p className="text-sm text-fg-muted" data-guide="project-readers-empty">
        <FormattedMessage {...messages.noReaders} />
      </p>
    );
  } else {
    const proposals = readers.data.some((reader) => reader.total.proposal > 0);
    body = (
      <div className="-mx-4 -mb-4 min-h-0 overflow-auto border-t border-line">
        <table className="w-full text-sm" aria-label={intl.formatMessage(messages.readersLabel)}>
          <thead className="sticky top-0 z-10 border-b border-line-strong bg-surface text-xs text-fg-muted">
            <tr>
              <th scope="col" className={TH}>
                <FormattedMessage {...messages.columnReader} />
              </th>
              <th scope="col" className={TH}>
                <FormattedMessage {...messages.columnRole} />
              </th>
              <th scope="col" className={TH}>
                <FormattedMessage {...messages.columnSubmitted} />
              </th>
              <th scope="col" className={TH}>
                <FormattedMessage {...messages.columnDrafts} />
              </th>
              {proposals && (
                <th scope="col" className={TH}>
                  <FormattedMessage {...messages.columnProposals} />
                </th>
              )}
              {tasks.map((task) => (
                <th
                  key={task.id}
                  scope="col"
                  className={cn(TH, "max-w-40 truncate")}
                  title={task.name}
                  data-task={task.id}
                >
                  {task.name}
                </th>
              ))}
              <th scope="col" className={TH}>
                <FormattedMessage {...messages.columnLastActive} />
              </th>
            </tr>
          </thead>
          <tbody>
            {readers.data.map((reader) => {
              const member = reader.kind === "user" ? byUser.get(reader.id) : undefined;
              const name =
                reader.kind === "processor"
                  ? (byProcessor.get(reader.id) ?? intl.formatMessage(messages.processor))
                  : reader.id === me.data?.id
                    ? intl.formatMessage(messages.you)
                    : (member?.email ?? intl.formatMessage(messages.formerMember));
              return (
                <tr
                  key={`${reader.kind}:${reader.id}`}
                  className="border-b border-line last:border-0 hover:bg-subtle"
                  data-guide="project-reader"
                  data-kind={reader.kind}
                >
                  <th scope="row" className="max-w-56 truncate px-3 py-2 text-start font-medium">
                    {name}
                  </th>
                  <td className={cn(TD, "text-fg-muted")}>
                    {reader.kind === "processor" ? (
                      <FormattedMessage {...messages.processor} />
                    ) : member ? (
                      <RoleName role={member.role} />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={TD} data-guide="project-reader-submitted">
                    {intl.formatNumber(reader.total.submitted)}
                  </td>
                  <td className={TD}>{intl.formatNumber(reader.total.draft)}</td>
                  {proposals && <td className={TD}>{intl.formatNumber(reader.total.proposal)}</td>}
                  {tasks.map((task) => (
                    <td key={task.id} className={TD} data-task={task.id}>
                      <TaskCell reader={reader} task={task.id} />
                    </td>
                  ))}
                  <td className={cn(TD, "text-fg-muted")}>
                    {intl.formatDate(reader.lastActive, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <Card
      title={<FormattedMessage {...messages.readers} />}
      action={
        canManage && (
          <Link
            to="/projects/$projectId/members"
            params={{ projectId: project.id }}
            className="rounded-control text-xs text-fg-muted underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:focus-ring"
            data-guide="project-readers-people"
          >
            <FormattedMessage {...messages.managePeople} />
          </Link>
        )
      }
      className={className}
      guide="project-readers"
    >
      {body}
    </Card>
  );
}
