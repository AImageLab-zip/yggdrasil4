import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge, Button, buttonClasses, EmptyState, TextField } from "@yggdrasil/ui";
import { ChevronDown, FolderOpen, Hourglass, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { Schemas } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import {
  invitationLogQuery,
  invitationsQuery,
  type Project,
  projectsQuery,
} from "../projects/data.ts";
import { filterProjects, LIST_PAGE, SEARCH_FROM } from "../projects/home.ts";
import { ProjectBadges, RoleName } from "../projects/ProjectBadges.tsx";
import { ProjectBanner } from "../projects/ProjectBanner.tsx";

const messages = defineMessages({
  title: { id: "projects.title", defaultMessage: "Projects" },
  loading: { id: "projects.loading", defaultMessage: "Loading projects…" },
  empty: {
    id: "projects.empty",
    defaultMessage: "You are not a member of any project yet.",
  },
  emptyNext: {
    id: "projects.emptyNext",
    defaultMessage:
      "Project admins invite members by email; invitations show here. To lead a study of your own, request a project.",
  },
  request: { id: "projects.request", defaultMessage: "Request a project" },
  listLabel: { id: "projects.listLabel", defaultMessage: "Your projects" },
  search: { id: "projects.search", defaultMessage: "Search projects" },
  searchPlaceholder: { id: "projects.searchPlaceholder", defaultMessage: "Title, slug or summary" },
  noMatch: { id: "projects.noMatch", defaultMessage: "No project matches the search." },
  setUp: { id: "projects.setUp", defaultMessage: "Set up" },
  invitationsTitle: { id: "projects.invitationsTitle", defaultMessage: "Invitations" },
  invited: { id: "projects.invited", defaultMessage: "Invited" },
  awaitingKey: { id: "projects.awaitingKey", defaultMessage: "Awaiting key" },
  invitedText: {
    id: "projects.invitedText",
    defaultMessage: "Set up your keys so that an admin can share the project key with you.",
  },
  awaitingKeyText: {
    id: "projects.awaitingKeyText",
    defaultMessage:
      "Your keys are ready. Only a project admin's app can share the project key with you: it does as soon as one of the admins below opens Yggdrasil, and they have been emailed that you are waiting. The project opens here by itself once it is shared.",
  },
  safetyCodes: {
    id: "projects.safetyCodes",
    defaultMessage:
      "If an admin calls to compare a safety code, it must match the one shown here for them:",
  },
});

const matching = defineMessage<{ count: number; total: number }>({
  id: "projects.matching",
  defaultMessage:
    "{count, plural, =0 {No projects} one {# project} other {# projects}} of {total, number} match",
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

/** Shell and keyed projects are set up by their admins in the wizard. */
function canSetUp(project: Project): boolean {
  return (
    (project.status === "shell" || project.status === "keyed") &&
    !!project.membership?.permissions.includes("manifest.edit")
  );
}

/** While a key is awaited, how often the invitations are read again (the admins' app shares it). */
const WAITING_POLL_MS = 15_000;

function Invitations() {
  const intl = useIntl();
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
  if (invitations.isError) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, invitations.error)}
      </p>
    );
  }
  if (!invitations.data?.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="invitations-title">
      <h2 id="invitations-title" className="text-lg font-semibold">
        <FormattedMessage {...messages.invitationsTitle} />
      </h2>
      <ul className="flex flex-col gap-2" data-guide="invitations">
        {invitations.data.map((invitation) => (
          <li
            key={invitation.projectId}
            className="flex flex-col gap-1 rounded-panel border border-line bg-surface p-3"
            data-guide="invitation"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{invitation.title}</span>
              <Badge tone="ash">
                <RoleName role={invitation.role} />
              </Badge>
              <Badge tone="warn">
                <Hourglass aria-hidden />
                <FormattedMessage
                  {...(invitation.state === "awaiting_key"
                    ? messages.awaitingKey
                    : messages.invited)}
                />
              </Badge>
            </div>
            <p className="text-xs text-fg-muted">
              <FormattedMessage
                {...(invitation.state === "awaiting_key"
                  ? messages.awaitingKeyText
                  : messages.invitedText)}
              />
            </p>
            {invitation.state === "awaiting_key" && invitation.admins.length > 0 && (
              <>
                <p className="text-xs text-fg-muted">
                  <FormattedMessage {...messages.safetyCodes} />
                </p>
                <ul className="flex flex-col gap-0.5">
                  {invitation.admins.map((admin) => (
                    <SafetyCode
                      key={admin.keys.userId}
                      projectId={invitation.projectId}
                      admin={admin}
                    />
                  ))}
                </ul>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The start page: the user's projects and pending invitations. */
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
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-semibold">
        <FormattedMessage {...messages.title} />
      </h1>
      <Invitations />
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
  );
}

/**
 * The user's projects: a search over title, slug and summary once the list is long enough to
 * need one, and the first {@link LIST_PAGE} matches with a "Show more" for the rest.
 */
export function ProjectList({ projects }: { projects: readonly Project[] }) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(LIST_PAGE);
  const searchable = projects.length >= SEARCH_FROM;
  const found = searchable ? filterProjects(projects, query) : [...projects];
  const visible = found.slice(0, shown);
  const rest = found.length - visible.length;
  return (
    <section className="flex flex-col gap-3">
      {searchable && (
        <div className="flex flex-col gap-1" data-guide="projects-search">
          <TextField
            type="search"
            label={intl.formatMessage(messages.search)}
            placeholder={intl.formatMessage(messages.searchPlaceholder)}
            value={query}
            onChange={(value) => {
              setQuery(value);
              setShown(LIST_PAGE);
            }}
            className="sm:max-w-sm"
          />
          <p role="status" className="text-xs text-fg-muted">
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
        <ul
          aria-label={intl.formatMessage(messages.listLabel)}
          className="flex flex-col gap-2"
          data-guide="project-list"
        >
          {visible.map((project) => (
            <li
              key={project.id}
              className="flex flex-wrap items-start gap-3 rounded-panel border border-line bg-surface p-3"
              data-guide="project-card"
            >
              <ProjectBanner
                project={project}
                className="w-36 shrink-0"
                guide="project-card-banner"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project.id }}
                  className="self-start rounded-control text-base font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                >
                  {project.title}
                </Link>
                <span className="font-mono text-xs text-fg-muted">{project.slug}</span>
                {project.summary && <p className="text-sm">{project.summary}</p>}
                <ProjectBadges project={project} />
              </div>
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
            </li>
          ))}
        </ul>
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
