/**
 * A project's home above its tabs: the main action (open the workspace, or set the project up)
 * with where the patients stand, and one tile per page the member's role may open, each with a
 * figure from the query that page reads too.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { buttonClasses, cn } from "@yggdrasil/ui";
import {
  Archive,
  BarChart3,
  Camera,
  Cpu,
  FileCog,
  KeyRound,
  type LucideIcon,
  PackageOpen,
  PanelsTopLeft,
  Settings2,
  Upload,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { projectIndexQuery } from "../data/sync.ts";
import { exportsQuery } from "../export/api.ts";
import { processorsQuery } from "../processors/api.ts";
import { snapshotsQuery } from "../snapshots/api.ts";
import type { Project } from "./data.ts";
import { type PatientCounts, type ProjectPageKey, patientCounts, primaryAction } from "./home.ts";
import { membersQuery } from "./members.ts";

const messages = defineMessages({
  workspace: { id: "project.workspace", defaultMessage: "Open the workspace" },
  setUp: { id: "project.setUp", defaultMessage: "Set up the project" },
  setUpText: {
    id: "project.home.setUpText",
    defaultMessage:
      "Describe the tasks, sites and structure, then publish the manifest to start collecting data.",
  },
  progressTitle: { id: "project.home.progressTitle", defaultMessage: "Patients" },
  progressLoading: { id: "project.home.progressLoading", defaultMessage: "Reading the index…" },
  noPatients: { id: "project.home.noPatients", defaultMessage: "No patients yet." },
  pages: { id: "project.home.pages", defaultMessage: "Project pages" },
  upload: { id: "project.upload", defaultMessage: "Upload data" },
  uploadText: {
    id: "project.home.uploadText",
    defaultMessage: "De-identified and encrypted in this browser.",
  },
  statistics: { id: "project.statistics", defaultMessage: "Statistics" },
  statisticsText: {
    id: "project.home.statisticsText",
    defaultMessage: "Progress, agreement and effort.",
  },
  members: { id: "project.members", defaultMessage: "Members" },
  membersText: {
    id: "project.home.membersText",
    defaultMessage: "Invitations, roles and the project key.",
  },
  keyChanges: { id: "project.keyChanges", defaultMessage: "Key changes" },
  keyChangesText: {
    id: "project.home.keyChangesText",
    defaultMessage: "Who joined and left, as the signed history says.",
  },
  processors: { id: "project.processors", defaultMessage: "Processors" },
  processorsText: {
    id: "project.home.processorsText",
    defaultMessage: "Programs that run on the data.",
  },
  export: { id: "project.export", defaultMessage: "Export" },
  exportText: {
    id: "project.home.exportText",
    defaultMessage: "Package data for use outside the platform.",
  },
  snapshots: { id: "project.snapshots", defaultMessage: "Snapshots" },
  snapshotsText: {
    id: "project.home.snapshotsText",
    defaultMessage: "Frozen releases of the dataset.",
  },
  manifest: { id: "project.manifest", defaultMessage: "Manifest" },
  manifestText: {
    id: "project.home.manifestText",
    defaultMessage: "Tasks, labels and structure.",
  },
  archive: { id: "project.archive", defaultMessage: "Archive" },
  archiveText: {
    id: "project.home.archiveText",
    defaultMessage: "Answers that manifest edits archived.",
  },
});

const completeOf = defineMessage<{ done: number; total: number }>({
  id: "project.home.complete",
  defaultMessage: "{done, number} of {total, plural, one {# patient} other {# patients}} complete",
});

const legend = defineMessages({
  done: { id: "project.home.done", defaultMessage: "Complete" },
  started: { id: "project.home.started", defaultMessage: "Started" },
  todo: { id: "project.home.todo", defaultMessage: "Not started" },
});

const legendValue = defineMessage<{ label: string; count: number }>({
  id: "project.home.legendValue",
  defaultMessage: "{label}: {count, number}",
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
  "h-12 w-full gap-2 px-6 text-base hover:border-ash-700 hover:bg-ash-700 focus-visible:focus-ring sm:w-auto [&_svg]:size-5",
);

/** The patients' bar: complete, started and not started, with the same in words below. */
function PatientProgress({ counts }: { counts: PatientCounts }) {
  const intl = useIntl();
  const share = (n: number) => `${(n / counts.total) * 100}%`;
  const parts = [
    { key: "done", count: counts.done, swatch: "bg-ash-600" },
    { key: "started", count: counts.started, swatch: "bg-ash-300" },
    { key: "todo", count: counts.todo, swatch: "bg-bark-200" },
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xl font-semibold tabular-nums" data-guide="project-progress-value">
        <FormattedMessage {...completeOf} values={{ done: counts.done, total: counts.total }} />
      </p>
      <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full bg-bark-200">
        {parts.map(
          (part) =>
            part.count > 0 && (
              <div key={part.key} className={part.swatch} style={{ width: share(part.count) }} />
            ),
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {parts.map((part) => (
          <li key={part.key} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={`size-2.5 rounded-full ${part.swatch}`} />
            <span className="tabular-nums">
              {intl.formatMessage(legendValue, {
                label: intl.formatMessage(legend[part.key]),
                count: part.count,
              })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Progress({ project }: { project: Project }) {
  const index = useQuery(projectIndexQuery(project.id));
  let body: ReactNode;
  if (!index.data) {
    body = (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.progressLoading} />
      </p>
    );
  } else {
    const counts = patientCounts(index.data);
    body =
      counts.total === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noPatients} />
        </p>
      ) : (
        <PatientProgress counts={counts} />
      );
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1" data-guide="project-progress">
      <h2 className="text-sm font-medium text-fg-muted">
        <FormattedMessage {...messages.progressTitle} />
      </h2>
      {body}
    </div>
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

/**
 * The project's main action, large: the workspace with where the patients stand, or the setup
 * wizard before the project has data. Nothing when the member may take neither.
 */
export function ProjectAction({ project }: { project: Project }) {
  const action = primaryAction(project);
  if (!action) return null;
  const readable = !!project.membership?.permissions.includes("data.read");
  return (
    <section className="flex flex-col gap-4 rounded-panel border border-ash-200 bg-ash-50 p-4 sm:flex-row sm:items-center sm:gap-6 sm:p-5">
      {action === "workspace" ? (
        <>
          {readable ? <Progress project={project} /> : <div className="sm:flex-1" />}
          <WorkspaceLink projectId={project.id} />
        </>
      ) : (
        <>
          <p className="min-w-0 flex-1 text-sm">
            <FormattedMessage {...messages.setUpText} />
          </p>
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: project.id }}
            className={bigAction}
            data-guide="project-setup"
          >
            <Settings2 aria-hidden />
            <FormattedMessage {...messages.setUp} />
          </Link>
        </>
      )}
    </section>
  );
}

const tileClasses =
  "group flex h-full items-start gap-3 rounded-panel border border-line bg-surface p-3 outline-none transition-colors hover:border-line-strong hover:bg-subtle focus-visible:focus-ring";

function TileBody({
  icon: Icon,
  title,
  text,
  figure,
}: {
  icon: LucideIcon;
  title: ReactNode;
  text: ReactNode;
  figure?: ReactNode;
}) {
  return (
    <>
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-control bg-ash-50 text-ash-700"
      >
        <Icon className="size-4.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="text-sm font-semibold">{title}</span>
          {figure && <span className="text-xs text-fg tabular-nums">{figure}</span>}
        </span>
        <span className="text-xs text-fg-muted">{text}</span>
      </span>
    </>
  );
}

function usePatients(project: Project, enabled: boolean): ReactNode {
  const index = useQuery({ ...projectIndexQuery(project.id), enabled });
  if (!index.data) return undefined;
  return <FormattedMessage {...figures.patients} values={{ count: index.data.patients.size }} />;
}

function useActiveMembers(project: Project): ReactNode {
  // The member list is admins' (usage.read); without it the tile shows no figure.
  const members = useQuery({
    ...membersQuery(project.id),
    enabled: !!project.membership?.permissions.includes("usage.read"),
  });
  if (!members.data) return undefined;
  const count = members.data.filter((member) => member.state === "active").length;
  return <FormattedMessage {...figures.members} values={{ count }} />;
}

function useActiveProcessors(projectId: string): ReactNode {
  const processors = useQuery(processorsQuery(projectId));
  if (!processors.data) return undefined;
  const count = processors.data.filter((processor) => processor.status === "active").length;
  return <FormattedMessage {...figures.processors} values={{ count }} />;
}

function useExports(projectId: string): ReactNode {
  const exports = useQuery(exportsQuery(projectId));
  if (!exports.data) return undefined;
  const count = exports.data.items.length;
  return exports.data.next ? (
    <FormattedMessage {...figures.moreExports} values={{ count }} />
  ) : (
    <FormattedMessage {...figures.exports} values={{ count }} />
  );
}

function useSealed(projectId: string): ReactNode {
  const snapshots = useQuery(snapshotsQuery(projectId));
  if (!snapshots.data) return undefined;
  const count = snapshots.data.filter((row) => row.sealed !== null).length;
  return <FormattedMessage {...figures.snapshots} values={{ count }} />;
}

function Tile({ project, page }: { project: Project; page: ProjectPageKey }) {
  const projectId = project.id;
  const params = { projectId };
  switch (page) {
    case "upload":
      return <UploadTile project={project} />;
    case "statistics":
      return (
        <Link
          to="/projects/$projectId/statistics"
          params={params}
          className={tileClasses}
          data-guide="project-statistics"
        >
          <TileBody
            icon={BarChart3}
            title={<FormattedMessage {...messages.statistics} />}
            text={<FormattedMessage {...messages.statisticsText} />}
          />
        </Link>
      );
    case "members":
      return <MembersTile project={project} />;
    case "keyChanges":
      return (
        <Link
          to="/projects/$projectId/key-changes"
          params={params}
          className={tileClasses}
          data-guide="project-key-changes"
        >
          <TileBody
            icon={KeyRound}
            title={<FormattedMessage {...messages.keyChanges} />}
            text={<FormattedMessage {...messages.keyChangesText} />}
          />
        </Link>
      );
    case "processors":
      return <ProcessorsTile projectId={projectId} />;
    case "export":
      return <ExportTile projectId={projectId} />;
    case "snapshots":
      return <SnapshotsTile projectId={projectId} />;
    case "manifest":
      return (
        <Link
          to="/projects/$projectId/setup"
          params={params}
          search={{ step: "review" }}
          className={tileClasses}
          data-guide="project-manifest"
        >
          <TileBody
            icon={FileCog}
            title={<FormattedMessage {...messages.manifest} />}
            text={<FormattedMessage {...messages.manifestText} />}
            figure={
              <FormattedMessage
                {...figures.version}
                values={{ version: project.manifestVersion ?? 0 }}
              />
            }
          />
        </Link>
      );
    case "archive":
      return (
        <Link
          to="/projects/$projectId/archive"
          params={params}
          className={tileClasses}
          data-guide="project-archive"
        >
          <TileBody
            icon={Archive}
            title={<FormattedMessage {...messages.archive} />}
            text={<FormattedMessage {...messages.archiveText} />}
          />
        </Link>
      );
  }
}

function UploadTile({ project }: { project: Project }) {
  const figure = usePatients(project, !!project.membership?.permissions.includes("data.read"));
  return (
    <Link
      to="/projects/$projectId/upload"
      params={{ projectId: project.id }}
      className={tileClasses}
      data-guide="project-upload"
    >
      <TileBody
        icon={Upload}
        title={<FormattedMessage {...messages.upload} />}
        text={<FormattedMessage {...messages.uploadText} />}
        figure={figure}
      />
    </Link>
  );
}

function MembersTile({ project }: { project: Project }) {
  const figure = useActiveMembers(project);
  return (
    <Link
      to="/projects/$projectId/members"
      params={{ projectId: project.id }}
      className={tileClasses}
      data-guide="project-members"
    >
      <TileBody
        icon={Users}
        title={<FormattedMessage {...messages.members} />}
        text={<FormattedMessage {...messages.membersText} />}
        figure={figure}
      />
    </Link>
  );
}

function ProcessorsTile({ projectId }: { projectId: string }) {
  const figure = useActiveProcessors(projectId);
  return (
    <Link
      to="/projects/$projectId/processors"
      params={{ projectId }}
      className={tileClasses}
      data-guide="project-processors"
    >
      <TileBody
        icon={Cpu}
        title={<FormattedMessage {...messages.processors} />}
        text={<FormattedMessage {...messages.processorsText} />}
        figure={figure}
      />
    </Link>
  );
}

function ExportTile({ projectId }: { projectId: string }) {
  const figure = useExports(projectId);
  return (
    <Link
      to="/projects/$projectId/export"
      params={{ projectId }}
      className={tileClasses}
      data-guide="project-export"
    >
      <TileBody
        icon={PackageOpen}
        title={<FormattedMessage {...messages.export} />}
        text={<FormattedMessage {...messages.exportText} />}
        figure={figure}
      />
    </Link>
  );
}

function SnapshotsTile({ projectId }: { projectId: string }) {
  const figure = useSealed(projectId);
  return (
    <Link
      to="/projects/$projectId/snapshots"
      params={{ projectId }}
      className={tileClasses}
      data-guide="project-snapshots"
    >
      <TileBody
        icon={Camera}
        title={<FormattedMessage {...messages.snapshots} />}
        text={<FormattedMessage {...messages.snapshotsText} />}
        figure={figure}
      />
    </Link>
  );
}

/** One tile per page the member may open; nothing when there is none. */
export function ProjectTiles({
  project,
  pages,
}: {
  project: Project;
  pages: readonly ProjectPageKey[];
}) {
  const intl = useIntl();
  if (pages.length === 0) return null;
  return (
    <nav aria-label={intl.formatMessage(messages.pages)} data-guide="project-pages">
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {pages.map((page) => (
          <li key={page} className="min-w-0">
            <Tile project={project} page={page} />
          </li>
        ))}
      </ul>
    </nav>
  );
}
