import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge, Button, buttonClasses, cn, EmptyState, Meter, TextField } from "@yggdrasil/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  CircleCheck,
  Download,
  FilePen,
  FolderOpen,
  Hourglass,
  KeyRound,
  type LucideIcon,
  Scale,
  Settings2,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { Schemas } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { FullAccessBadges } from "../processors/ProcessorBadges.tsx";
import {
  invitationLogQuery,
  invitationsQuery,
  type Project,
  projectsQuery,
} from "../projects/data.ts";
import { DemoBadge } from "../projects/demo.tsx";
import {
  filterProjects,
  hasData,
  LIST_PAGE,
  type ProjectSort,
  SEARCH_FROM,
  sortProjects,
} from "../projects/home.ts";
import {
  canSetUp,
  NEEDS_SHOWN,
  type Need,
  type NeedKind,
  sortNeeds,
  useNeeds,
  weekAgo,
} from "../projects/needs.ts";
import { EncryptionBadge, RoleName, SiteBadges, StatusBadge } from "../projects/ProjectBadges.tsx";
import { ProjectBanner } from "../projects/ProjectBanner.tsx";
import { progressQuery } from "../projects/progress.ts";

const messages = defineMessages({
  title: { id: "projects.title", defaultMessage: "Projects" },
  loading: { id: "projects.loading", defaultMessage: "Loading projects…" },
  empty: {
    id: "projects.empty",
    defaultMessage: "No projects yet",
  },
  emptyNext: {
    id: "projects.emptyNext",
    defaultMessage: "Invitations appear here. Or request a project.",
  },
  request: { id: "projects.request", defaultMessage: "Request a project" },
  listLabel: { id: "projects.listLabel", defaultMessage: "Your projects" },
  search: { id: "projects.search", defaultMessage: "Search projects" },
  searchPlaceholder: { id: "projects.searchPlaceholder", defaultMessage: "Title, slug or summary" },
  noMatch: { id: "projects.noMatch", defaultMessage: "No matches" },
  setUp: { id: "projects.setUp", defaultMessage: "Set up" },
  invitationsTitle: { id: "projects.invitationsTitle", defaultMessage: "Invitations" },
  needsYou: { id: "projects.needsYou", defaultMessage: "Needs you" },
  nothing: { id: "projects.nothing", defaultMessage: "Nothing waiting" },
  needSetup: { id: "projects.need.setup", defaultMessage: "Setup unfinished" },
  needsList: { id: "projects.need.list", defaultMessage: "Waiting items" },
  actionReview: { id: "projects.need.review", defaultMessage: "Review" },
  actionOpen: { id: "projects.need.open", defaultMessage: "Open" },
  actionDownload: { id: "projects.need.download", defaultMessage: "Download" },
  actionContinue: { id: "projects.need.continue", defaultMessage: "Continue" },
  columnProject: { id: "projects.column.project", defaultMessage: "Project" },
  columnStatus: { id: "projects.column.status", defaultMessage: "Status" },
  columnRole: { id: "projects.column.role", defaultMessage: "Your role" },
  columnProtection: { id: "projects.column.protection", defaultMessage: "Protection" },
  columnProgress: { id: "projects.column.progress", defaultMessage: "Required tasks" },
  columnAction: { id: "projects.column.action", defaultMessage: "Next step" },
  invited: { id: "projects.invited", defaultMessage: "Invited" },
  awaitingKey: { id: "projects.awaitingKey", defaultMessage: "Awaiting key" },
  invitedText: {
    id: "projects.invitedText",
    defaultMessage: "Set up your keys to receive the project key.",
  },
  awaitingKeyText: {
    id: "projects.awaitingKeyShort",
    defaultMessage: "Waiting for an admin to share the key. Admins were emailed.",
  },
  safetyCodes: {
    id: "projects.safetyCodes",
    defaultMessage: "If an admin calls, their safety code must match:",
  },
});

const matching = defineMessage<{ count: number; total: number }>({
  id: "projects.matching",
  defaultMessage:
    "{count, plural, =0 {No projects} one {# project} other {# projects}} of {total, number} match",
});

const progressMessage = defineMessage<{ done: number; total: number }>({
  id: "projects.progress",
  defaultMessage: "{done, number} of {total, number}",
});

const needKeys = defineMessage<{ count: number }>({
  id: "projects.need.keys",
  defaultMessage:
    "{count, plural, one {# person waits for access} other {# people wait for access}}",
});

const needJobs = defineMessage<{ count: number }>({
  id: "projects.need.jobs",
  defaultMessage: "{count, plural, one {# failed job} other {# failed jobs}} this week",
});

const needConsensus = defineMessage<{ count: number }>({
  id: "projects.need.consensus",
  defaultMessage:
    "{count, plural, one {# item ready for consensus} other {# items ready for consensus}}",
});

const needRelease = defineMessage<{ count: number }>({
  id: "projects.need.release",
  defaultMessage: "{count, plural, one {Release ready} other {# releases ready}}",
});

const needDrafts = defineMessage<{ count: number }>({
  id: "projects.need.drafts",
  defaultMessage: "{count, plural, one {# draft to finish} other {# drafts to finish}}",
});

const expiresOn = defineMessage<{ title: string; date: Date }>({
  id: "projects.need.expires",
  defaultMessage: "{title} · expires {date, date, medium}",
});

const moreNeeds = defineMessage<{ count: number }>({
  id: "projects.need.more",
  defaultMessage: "+{count, number} more",
});

const showMore = defineMessage<{ count: number }>({
  id: "projects.showMore",
  defaultMessage: "Show {count, number} more",
});

const showingOf = defineMessage<{ shown: number; total: number }>({
  id: "projects.showingOf",
  defaultMessage: "Showing {shown, number} of {total, number}",
});

type ProjectAdmin = Schemas["ProjectAdmin"];

/**
 * The project safety code of this user's keys and an admin's (specs/ygg1 §15.1): over the root
 * of the project's log, which this browser verifies and pins first, and with the admin's keys as
 * that log names them. A forged history, even one listing the real admin's real keys, gives
 * another code than the admin's app shows (review finding G2-H1).
 */
function SafetyCode({ projectId, admin }: { projectId: string; admin: ProjectAdmin }) {
  const code = useQuery({
    queryKey: [...KEYED, projectId, "safety-code", admin.keys.userId, admin.keys.fingerprint],
    queryFn: async ({ client }) => {
      // A log alert, or a log that does not name this admin, fails here: no code is shown.
      await client.ensureQueryData(invitationLogQuery(projectId));
      return keyWorker().memberSafetyCode(projectId, admin.keys.userId, { admin: true });
    },
    retry: false,
  });
  const intl = useIntl();
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-2 text-xs"
      data-guide="invitation-safety-code"
    >
      <span>{admin.email}</span>
      {code.isError ? (
        <span role="alert" className="text-error-fg">
          {errorMessage(intl, code.error)}
        </span>
      ) : (
        <span className="font-mono" translate="no">
          {code.data ?? "…"}
        </span>
      )}
    </li>
  );
}

/** While a key is awaited, how often the invitations are read again (the admins' app shares it). */
const WAITING_POLL_MS = 15_000;

type Invitation = Schemas["PendingMembership"];

function useInvitations() {
  const queryClient = useQueryClient();
  const invitations = useQuery({
    ...invitationsQuery,
    refetchInterval: (query) =>
      query.state.data?.some((invitation) => invitation.state === "awaiting_key")
        ? WAITING_POLL_MS
        : false,
  });
  // A key shared meanwhile: the invitation leaves the list and the project joins the user's.
  const pending = invitations.data?.map((invitation) => invitation.projectId).join(",");
  useEffect(() => {
    if (pending !== undefined)
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
  }, [pending, queryClient]);
  return invitations;
}

function InvitationItem({ invitation }: { invitation: Invitation }) {
  const awaiting = invitation.state === "awaiting_key";
  return (
    <li
      className="flex flex-col gap-1.5 border-b border-line py-2.5 first:pt-0 last:border-0"
      data-guide="invitation"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="me-auto text-sm font-medium">{invitation.title}</span>
        <Badge tone="ash">
          <RoleName role={invitation.role} />
        </Badge>
        <Badge tone="warn">
          <Hourglass aria-hidden />
          <FormattedMessage {...(awaiting ? messages.awaitingKey : messages.invited)} />
        </Badge>
      </div>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...(awaiting ? messages.awaitingKeyText : messages.invitedText)} />
      </p>
      {awaiting && invitation.admins.length > 0 && (
        <>
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.safetyCodes} />
          </p>
          <ul className="flex flex-col gap-0.5">
            {invitation.admins.map((admin) => (
              <SafetyCode key={admin.keys.userId} projectId={invitation.projectId} admin={admin} />
            ))}
          </ul>
        </>
      )}
    </li>
  );
}

const NEED_ICONS: Record<NeedKind, LucideIcon> = {
  keys: KeyRound,
  jobs: TriangleAlert,
  consensus: Scale,
  release: Download,
  drafts: FilePen,
  setup: Settings2,
};

const linkClasses = `${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`;

/** The page a line's action opens, with its name. */
function NeedAction({ need }: { need: Need }) {
  const projectId = need.project.id;
  switch (need.kind) {
    case "keys":
      return (
        <Link to="/projects/$projectId/people" params={{ projectId }} className={linkClasses}>
          <FormattedMessage {...messages.actionReview} />
        </Link>
      );
    case "jobs":
      return (
        <Link
          to="/projects/$projectId/processors"
          params={{ projectId }}
          search={{ view: "jobs", status: "failed", from: weekAgo().day }}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionReview} />
        </Link>
      );
    case "consensus":
      return (
        <Link
          to="/projects/$projectId/workspace"
          params={{ projectId }}
          search={need.item ? { item: need.item } : {}}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionOpen} />
        </Link>
      );
    case "release":
      return (
        <Link to="/projects/$projectId/releases" params={{ projectId }} className={linkClasses}>
          <FormattedMessage {...messages.actionDownload} />
        </Link>
      );
    case "drafts":
      return (
        <Link to="/projects/$projectId/workspace" params={{ projectId }} className={linkClasses}>
          <FormattedMessage {...messages.actionContinue} />
        </Link>
      );
    case "setup":
      return (
        <Link
          to="/projects/$projectId/setup"
          params={{ projectId }}
          className={linkClasses}
          data-guide="needs-setup-continue"
        >
          <FormattedMessage {...messages.actionContinue} />
        </Link>
      );
  }
}

function NeedItem({ need }: { need: Need }) {
  const intl = useIntl();
  const Icon = NEED_ICONS[need.kind];
  const values = { count: need.count };
  const text = {
    keys: () => intl.formatMessage(needKeys, values),
    jobs: () => intl.formatMessage(needJobs, values),
    consensus: () => intl.formatMessage(needConsensus, values),
    release: () => intl.formatMessage(needRelease, values),
    drafts: () => intl.formatMessage(needDrafts, values),
    setup: () => intl.formatMessage(messages.needSetup),
  }[need.kind]();
  const detail =
    need.kind === "release" && need.expires
      ? intl.formatMessage(expiresOn, { title: need.project.title, date: new Date(need.expires) })
      : need.project.title;
  return (
    <li
      className="flex items-center gap-3 border-b border-line py-2.5 last:border-0"
      data-guide={need.kind === "setup" ? "needs-setup" : `needs-${need.kind}`}
      data-project={need.project.id}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          need.kind === "jobs" || need.kind === "keys" ? "text-warn-fg" : "text-fg-muted",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{text}</span>
        <span className="truncate text-xs text-fg-muted" title={detail}>
          {detail}
        </span>
      </div>
      <NeedAction need={need} />
    </li>
  );
}

/**
 * What waits for the user: invitations (with the admins' safety codes while a key is awaited),
 * then one line per project and kind (`projects/needs.ts`), the first {@link NEEDS_SHOWN} until
 * "+N more".
 */
function NeedsYou({ projects, className }: { projects: readonly Project[]; className?: string }) {
  const intl = useIntl();
  const invitations = useInvitations();
  const found = useNeeds(projects);
  const needs = useMemo(() => sortNeeds(found.needs, intl.locale), [found.needs, intl.locale]);
  const [all, setAll] = useState(false);
  const shown = all ? needs : needs.slice(0, NEEDS_SHOWN);
  const rest = needs.length - shown.length;
  const count = (invitations.data?.length ?? 0) + needs.length;
  return (
    <section
      aria-labelledby="needs-you-title"
      className={cn(
        "flex min-h-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4",
        className,
      )}
      data-guide="needs-you"
    >
      <h2 id="needs-you-title" className="flex items-center gap-2 text-sm font-semibold">
        <FormattedMessage {...messages.needsYou} />
        {count > 0 && (
          <span
            className="inline-flex min-w-5 items-center justify-center rounded-full bg-ash-600 px-1.5 text-xs font-medium text-on-fill tabular-nums"
            data-guide="needs-you-count"
          >
            {count}
          </span>
        )}
      </h2>
      {invitations.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, invitations.error)}
        </p>
      )}
      {count === 0 && !invitations.isPending && !found.loading && (
        <p className="flex items-center gap-2 text-sm text-fg-muted" data-guide="needs-you-nothing">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-ok-fg" />
          <FormattedMessage {...messages.nothing} />
        </p>
      )}
      {count > 0 && (
        <div className="-me-2 flex min-h-0 flex-col overflow-y-auto pe-2">
          {!!invitations.data?.length && (
            <ul aria-label={intl.formatMessage(messages.invitationsTitle)} data-guide="invitations">
              {invitations.data.map((invitation) => (
                <InvitationItem key={invitation.projectId} invitation={invitation} />
              ))}
            </ul>
          )}
          {shown.length > 0 && (
            <ul aria-label={intl.formatMessage(messages.needsList)} data-guide="needs-list">
              {shown.map((need) => (
                <NeedItem key={`${need.kind}:${need.project.id}`} need={need} />
              ))}
            </ul>
          )}
          {rest > 0 && (
            <Button
              variant="ghost"
              onPress={() => setAll(true)}
              className="self-start"
              data-guide="needs-more"
            >
              <FormattedMessage {...moreNeeds} values={{ count: rest }} />
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** The start page: what needs the user, and their projects. */
export function ProjectsPage() {
  usePageGuide(TOURS.projects, "projects");
  const intl = useIntl();
  const projects = useQuery(projectsQuery);
  // Projects that left the list without being opened again forget their kept index here.
  const listed = projects.data?.map((project) => project.id).join(",");
  useEffect(() => {
    if (listed === undefined) return;
    keyWorker()
      .forgetUnlisted(listed ? listed.split(",") : [])
      .catch(() => undefined);
  }, [listed]);
  return (
    <div className="mx-auto flex h-full w-full max-w-[120rem] flex-col gap-4">
      <h1 className="text-2xl font-semibold">
        <FormattedMessage {...messages.title} />
      </h1>
      {/* The list comes first in the DOM, as on screen from `lg` (keyboard order); narrower, Needs
          you is shown above it. One column that never grows wider than the screen. */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-1">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {projects.isPending && (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.loading} />
            </p>
          )}
          {projects.isError && (
            <p role="alert" className="text-sm text-error-fg">
              {errorMessage(intl, projects.error)}
            </p>
          )}
          {projects.data?.length === 0 && (
            <EmptyState
              icon={FolderOpen}
              title={<FormattedMessage {...messages.empty} />}
              description={<FormattedMessage {...messages.emptyNext} />}
              action={
                <Link
                  to="/request"
                  className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
                  data-guide="projects-request"
                >
                  <FormattedMessage {...messages.request} />
                </Link>
              }
              data-guide="projects-empty"
            />
          )}
          {!!projects.data?.length && <ProjectList projects={projects.data} />}
        </div>
        <NeedsYou
          projects={projects.data ?? []}
          className="min-w-0 max-lg:order-first lg:max-h-full lg:self-start"
        />
      </div>
    </div>
  );
}

/**
 * The required tasks' completed targets of all their targets (every task's when none is
 * required), from the server's counts; tasks whose targets the server cannot count are left out.
 */
function ProjectProgress({ project }: { project: Project }) {
  const intl = useIntl();
  const enabled = hasData(project) && !!project.membership?.permissions.includes("data.read");
  const progress = useQuery({ ...progressQuery(project.id), enabled });
  if (!enabled) return <span className="text-fg-muted">—</span>;
  if (!progress.data) return <span className="text-fg-muted">…</span>;
  const required = progress.data.tasks.filter((task) => task.required);
  const counted = (required.length > 0 ? required : progress.data.tasks).filter(
    (task) => task.targets !== null,
  );
  const total = counted.reduce((sum, task) => sum + (task.targets ?? 0), 0);
  if (total === 0) return <span className="text-fg-muted">—</span>;
  const done = counted.reduce((sum, task) => sum + Math.min(task.completed, task.targets ?? 0), 0);
  const label = intl.formatMessage(progressMessage, { done, total });
  return (
    <span className="flex min-w-32 items-center gap-2" data-guide="project-card-progress">
      <Meter
        value={done}
        maxValue={total}
        aria-label={label}
        valueLabel={label}
        warnAt={2}
        errorAt={2}
        className="flex-1"
      />
      <span className="text-xs whitespace-nowrap text-fg-muted tabular-nums">{label}</span>
    </span>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
  children,
  className,
}: {
  column: ProjectSort["column"];
  sort: ProjectSort | null;
  onSort: (column: ProjectSort["column"]) => void;
  children: ReactNode;
  className?: string;
}) {
  const direction = sort?.column === column ? sort.direction : null;
  const Icon =
    direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowUpDown;
  return (
    <th
      scope="col"
      aria-sort={direction ?? "none"}
      className={cn("px-3 py-2 text-start font-medium", className)}
    >
      <AriaButton
        onPress={() => onSort(column)}
        className="inline-flex items-center gap-1 rounded-control outline-none hover:text-fg data-focus-visible:focus-ring"
      >
        {children}
        <Icon aria-hidden className={cn("size-3", direction ? "text-fg" : "text-fg-muted")} />
      </AriaButton>
    </th>
  );
}

/**
 * The user's projects as a table, sortable by title, status and role: a search over title, slug
 * and summary once the list is long enough to need one, and the first {@link LIST_PAGE} matches
 * with a "Show more" for the rest.
 */
export function ProjectList({ projects }: { projects: readonly Project[] }) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(LIST_PAGE);
  const [sort, setSort] = useState<ProjectSort | null>(null);
  const searchable = projects.length >= SEARCH_FROM;
  const found = useMemo(() => {
    const matched = searchable ? filterProjects(projects, query) : [...projects];
    return sort ? sortProjects(matched, sort, intl.locale) : matched;
  }, [projects, query, searchable, sort, intl.locale]);
  const visible = found.slice(0, shown);
  const rest = found.length - visible.length;
  const onSort = (column: ProjectSort["column"]) =>
    setSort((current) =>
      current?.column === column
        ? { column, direction: current.direction === "ascending" ? "descending" : "ascending" }
        : { column, direction: "ascending" },
    );
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      {searchable && (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1" data-guide="projects-search">
          <TextField
            type="search"
            label={intl.formatMessage(messages.search)}
            placeholder={intl.formatMessage(messages.searchPlaceholder)}
            value={query}
            onChange={(value) => {
              setQuery(value);
              setShown(LIST_PAGE);
            }}
            className="w-full sm:max-w-sm"
          />
          <p role="status" className="pb-2 text-xs text-fg-muted">
            {query.trim() &&
              intl.formatMessage(matching, { count: found.length, total: projects.length })}
          </p>
        </div>
      )}
      {found.length === 0 && (
        <p className="text-sm text-fg-muted" data-guide="projects-no-match">
          <FormattedMessage {...messages.noMatch} />
        </p>
      )}
      {found.length > 0 && (
        <div className="min-h-0 overflow-auto rounded-panel border border-line bg-surface">
          <table
            aria-label={intl.formatMessage(messages.listLabel)}
            className="w-full text-sm"
            data-guide="project-list"
          >
            <thead className="sticky top-0 z-10 border-b border-line-strong bg-surface text-xs text-fg-muted">
              <tr>
                <SortHeader column="title" sort={sort} onSort={onSort}>
                  <FormattedMessage {...messages.columnProject} />
                </SortHeader>
                <SortHeader column="status" sort={sort} onSort={onSort}>
                  <FormattedMessage {...messages.columnStatus} />
                </SortHeader>
                <SortHeader column="role" sort={sort} onSort={onSort} className="max-md:hidden">
                  <FormattedMessage {...messages.columnRole} />
                </SortHeader>
                <th scope="col" className="px-3 py-2 text-start font-medium max-2xl:hidden">
                  <FormattedMessage {...messages.columnProtection} />
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium max-lg:hidden">
                  <FormattedMessage {...messages.columnProgress} />
                </th>
                <th scope="col" className="px-3 py-2 text-end font-medium">
                  <span className="sr-only">
                    <FormattedMessage {...messages.columnAction} />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((project) => (
                <ProjectRow key={project.id} project={project} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rest > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onPress={() => setShown((count) => count + LIST_PAGE)} data-guide="projects-more">
            <ChevronDown aria-hidden />
            <FormattedMessage {...showMore} values={{ count: Math.min(rest, LIST_PAGE) }} />
          </Button>
          <span className="text-xs text-fg-muted">
            <FormattedMessage
              {...showingOf}
              values={{ shown: visible.length, total: found.length }}
            />
          </span>
        </div>
      )}
    </section>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const { membership } = project;
  return (
    <tr
      className="border-b border-line align-middle last:border-0 hover:bg-subtle"
      data-guide="project-card"
    >
      <td className="px-3 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <ProjectBanner
            project={project}
            className="w-16 shrink-0 max-xl:hidden"
            guide="project-card-banner"
          />
          <div className="flex min-w-40 flex-col gap-0.5 lg:min-w-52">
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="self-start rounded-control font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
            >
              {project.title}
            </Link>
            {project.summary && (
              <span className="line-clamp-1 text-xs text-fg-muted">{project.summary}</span>
            )}
          </div>
        </div>
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-1">
          <StatusBadge status={project.status} />
          <DemoBadge project={project} />
        </div>
      </td>
      <td className="px-3 py-2 max-md:hidden">
        {membership && (
          <div className="flex flex-wrap gap-1">
            <Badge tone="ash" data-guide="project-role">
              <RoleName role={membership.role} />
            </Badge>
            <SiteBadges project={project} />
          </div>
        )}
      </td>
      <td className="px-3 py-2 max-2xl:hidden">
        <div className="flex flex-wrap gap-1">
          <EncryptionBadge project={project} />
          {membership && <FullAccessBadges project={project} />}
        </div>
      </td>
      <td className="px-3 py-2 max-lg:hidden">
        <ProjectProgress project={project} />
      </td>
      <td className="px-3 py-2 text-end">
        {canSetUp(project) && (
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: project.id }}
            className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
            data-guide="project-setup"
          >
            <Settings2 aria-hidden />
            <FormattedMessage {...messages.setUp} />
          </Link>
        )}
      </td>
    </tr>
  );
}
