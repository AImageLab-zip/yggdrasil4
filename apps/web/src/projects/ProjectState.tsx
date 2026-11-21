import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { buttonClasses, PageState } from "@yggdrasil/ui";
import { ArrowLeft, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage } from "react-intl";
import { ApiError } from "../api/client.ts";
import { isVisitor, type Project, projectsQuery } from "./data.ts";
import { JoinRequestButton } from "./demo.tsx";
import { ProjectForgotten } from "./ProjectForgotten.tsx";
import { StatusText } from "./StatusNotice.tsx";

const messages = defineMessages({
  missingTitle: { id: "projectState.missingTitle", defaultMessage: "No access to this project" },
  missing: {
    id: "projectState.missing",
    defaultMessage:
      "It does not exist, or you are not in it. Ask a project admin for an invitation.",
  },
  restricted: {
    id: "projectState.restricted",
    defaultMessage: "Ask a project admin if you need it.",
  },
  visitorRestricted: {
    id: "projectState.visitorRestricted",
    defaultMessage: "Members only. Ask to join to see more of this demo.",
  },
  suspendedTitle: { id: "projectState.suspendedTitle", defaultMessage: "Project suspended" },
  projects: { id: "projectState.projects", defaultMessage: "Back to projects" },
  overview: { id: "projectState.overview", defaultMessage: "Back to the overview" },
});

/** Whether a project read was refused because the project is suspended (nothing opens). */
export function projectSuspended(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.slug === "project-status";
}

/**
 * Whether a project query's error means the project cannot be shown at all: it does not exist,
 * the account is not (or no longer) a member, the address holds no project ID, or the project
 * is suspended.
 */
export function projectUnavailable(error: unknown): boolean {
  return (
    (error instanceof ApiError && (error.status === 404 || error.status === 422)) ||
    projectSuspended(error)
  );
}

/** A suspended project's state: since when and why, from the projects list. */
function ProjectSuspended({ projectId }: { projectId: string }) {
  const projects = useQuery(projectsQuery);
  const project = projects.data?.find((each) => each.id === projectId);
  return (
    <PageState
      icon={Lock}
      title={project?.title ?? <FormattedMessage {...messages.suspendedTitle} />}
      description={
        <StatusText
          project={{ status: "suspended", statusChange: project?.statusChange ?? null }}
        />
      }
      action={
        <Link to="/" className={back}>
          <ArrowLeft aria-hidden />
          <FormattedMessage {...messages.projects} />
        </Link>
      }
      data-guide="project-suspended"
    />
  );
}

const back = `${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`;

/**
 * Every project route's "you cannot see this project" state: the page's heading, why, who can
 * help, and the way back to the projects. After a 404 the browser also forgets what it kept for
 * the project, and says so.
 */
export function ProjectUnavailable({ projectId, error }: { projectId: string; error?: unknown }) {
  if (projectSuspended(error)) return <ProjectSuspended projectId={projectId} />;
  const removed = error instanceof ApiError && error.status === 404;
  return (
    <PageState
      icon={Lock}
      title={<FormattedMessage {...messages.missingTitle} />}
      description={<FormattedMessage {...messages.missing} />}
      action={
        <Link to="/" className={back}>
          <ArrowLeft aria-hidden />
          <FormattedMessage {...messages.projects} />
        </Link>
      }
      details={removed && <ProjectForgotten projectId={projectId} />}
      data-guide="project-not-found"
    />
  );
}

/**
 * A project page the member's role may not open: what it is for (`title`, the page's heading),
 * who can help, and the way back to the project's overview. A demo project's visitor (`project`)
 * is told the page is for members, with the request to join.
 */
export function ProjectRestricted({
  projectId,
  title,
  project,
}: {
  projectId: string;
  title: ReactNode;
  project?: Project | undefined;
}) {
  const visitor = !!project && isVisitor(project);
  return (
    <PageState
      icon={Lock}
      title={title}
      description={
        <FormattedMessage {...(visitor ? messages.visitorRestricted : messages.restricted)} />
      }
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {visitor && <JoinRequestButton project={project} />}
          <Link to="/projects/$projectId" params={{ projectId }} className={back}>
            <ArrowLeft aria-hidden />
            <FormattedMessage {...messages.overview} />
          </Link>
        </div>
      }
      data-guide="project-restricted"
    />
  );
}
