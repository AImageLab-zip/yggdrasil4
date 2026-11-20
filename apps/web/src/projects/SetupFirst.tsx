import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { Tour } from "@yggdrasil/specs";
import { buttonClasses } from "@yggdrasil/ui";
import { ArrowLeft, Settings2 } from "lucide-react";
import type { ComponentType } from "react";
import { defineMessages, FormattedMessage } from "react-intl";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { type Project, type ProjectStatus, projectQuery } from "./data.ts";
import { ProjectUnavailable, projectUnavailable } from "./ProjectState.tsx";

const messages = defineMessages({
  title: { id: "setupFirst.title", defaultMessage: "Finish setup first" },
  admin: {
    id: "setupFirst.admin",
    defaultMessage:
      "Not active yet. Finish setup: publish, add a site, create the key, add a second admin.",
  },
  member: {
    id: "setupFirst.member",
    defaultMessage: "Not active yet. Admins are setting it up.",
  },
  setUp: { id: "setupFirst.setUp", defaultMessage: "Set up the project" },
  home: { id: "setupFirst.home", defaultMessage: "Project home" },
  loading: { id: "setupFirst.loading", defaultMessage: "Loading the project…" },
});

/** Statuses before activation: only the project home, Members and the setup wizard serve them. */
export const SETTING_UP: ReadonlySet<ProjectStatus> = new Set(["shell", "keyed"]);

/** Whether the project is still being set up (spec §8: `shell` or `keyed`). */
export function settingUp(project: Pick<Project, "status">): boolean {
  return SETTING_UP.has(project.status);
}

/** The state a project page shows, reached by URL, while the project is not active yet. */
export function SetupFirst({ project }: { project: Project }) {
  usePageGuide(TOURS["setup-first"] as Tour);
  const canSetUp = !!project.membership?.permissions.includes("manifest.edit");
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 p-4" data-guide="setup-first">
      <h1 className="text-xl font-semibold">
        <FormattedMessage {...messages.title} />
      </h1>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...(canSetUp ? messages.admin : messages.member)} />
      </p>
      <div className="flex flex-wrap gap-2" data-guide="setup-first-links">
        {canSetUp && (
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: project.id }}
            className={`${buttonClasses("primary")} hover:bg-ash-700 focus-visible:focus-ring`}
          >
            <Settings2 aria-hidden />
            <FormattedMessage {...messages.setUp} />
          </Link>
        )}
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
        >
          <ArrowLeft aria-hidden />
          <FormattedMessage {...messages.home} />
        </Link>
      </div>
    </div>
  );
}

/**
 * Wraps a project page that needs an active project's data and keys: while the project is in
 * `statuses` (by default `shell` or `keyed`), the page shows `SetupFirst` instead of failing on a
 * log that has no genesis record yet or on the API's `project-status` refusals. A project the
 * account cannot read (404, or no project ID: 422) shows `ProjectUnavailable` and the page never
 * mounts; other errors go to the page, which handles them.
 *
 * The gate waits only for the first answer: the page's own `useQuery` fetches a failed query
 * again when it mounts, and a query without data is `pending` while it fetches, so a gate that
 * waited again would unmount the page and mount it again for ever (one request per round).
 */
export function setupGated<P extends object>(
  Page: ComponentType<P>,
  statuses: ReadonlySet<ProjectStatus> = SETTING_UP,
): ComponentType<P> {
  function Gated(props: P) {
    const { projectId } = useParams({ strict: false }) as { projectId?: string };
    const project = useQuery({ ...projectQuery(projectId ?? ""), enabled: !!projectId });
    if (projectId && project.isPending && !project.isFetched) {
      return (
        <p role="status" className="mx-auto max-w-3xl text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      );
    }
    if (projectId && !project.data && projectUnavailable(project.error)) {
      return <ProjectUnavailable projectId={projectId} error={project.error} />;
    }
    if (project.data && statuses.has(project.data.status)) {
      return <SetupFirst project={project.data} />;
    }
    return <Page {...props} />;
  }
  Gated.displayName = `SetupGated(${Page.displayName ?? Page.name})`;
  return Gated;
}
