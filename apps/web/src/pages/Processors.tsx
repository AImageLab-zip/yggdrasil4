/**
 * A project's processors and jobs (spec §10): registrations and their tokens for admins, and the
 * jobs with their decrypted logs for every member.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { JobsPanel } from "../processors/JobsPanel.tsx";
import { ProcessorsPanel } from "../processors/ProcessorsPanel.tsx";
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/processors");

const messages = defineMessages({
  back: { id: "processorsPage.back", defaultMessage: "Back to the project" },
  loading: { id: "processorsPage.loading", defaultMessage: "Loading the project…" },
  notFound: {
    id: "processorsPage.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
});

function Page({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId));
  const me = useQuery(meQuery);
  const intl = useIntl();
  const manifest = usePublishedManifest(project.data);
  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p role="alert" className="text-sm">
          <FormattedMessage {...messages.notFound} />
        </p>
        <ProjectForgotten projectId={projectId} />
      </div>
    );
  }
  if (project.isError) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, project.error)}
      </p>
    );
  }
  if (!project.data || !me.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  return (
    <>
      <header className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold">{project.data.title}</h1>
        <ProjectBadges project={project.data} />
      </header>
      <ProcessorsPanel project={project.data} manifest={manifest} />
      <JobsPanel project={project.data} userId={me.data.id} />
    </>
  );
}

export function ProcessorsPage() {
  usePageGuide(TOURS.processors);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <Page projectId={projectId} />
    </div>
  );
}
