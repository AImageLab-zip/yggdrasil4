/**
 * A project's statistics (spec §6, WP-82): the dataset's figures and the annotations' (progress,
 * agreement between annotators, each annotator's figures), computed in this browser from what
 * the member can decrypt. The server cannot compute them: it never sees answers. Nothing
 * computed here is stored.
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
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { NotFoundInLayout } from "../shell/RouteStates.tsx";
import { StatisticsView } from "../stats/StatisticsView.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/statistics");

const messages = defineMessages({
  back: { id: "statsPage.back", defaultMessage: "Back to the project" },
  title: { id: "statsPage.title", defaultMessage: "Statistics" },
  intro: {
    id: "statsPage.intro",
    defaultMessage:
      "Computed in this browser from the data you can decrypt. Nothing computed here is sent to the server or kept.",
  },
  loading: { id: "statsPage.loading", defaultMessage: "Loading the project…" },
});

function Page({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId));
  const me = useQuery(meQuery);
  const intl = useIntl();
  const manifest = usePublishedManifest(project.data);
  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <>
        <NotFoundInLayout />
        <ProjectForgotten projectId={projectId} />
      </>
    );
  }
  if (project.isError) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, project.error)}
      </p>
    );
  }
  if (!project.data || !me.data || ((project.data.manifestVersion ?? 0) > 0 && !manifest)) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  if (!manifest || !project.data.membership?.permissions.includes("data.read")) {
    return <NotFoundInLayout />;
  }
  return (
    <>
      <header className="flex flex-col gap-1.5" data-guide="stats-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
          <span className="text-fg-muted"> · {project.data.title}</span>
        </h1>
        <ProjectBadges project={project.data} />
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      <StatisticsView project={project.data} manifest={manifest} userId={me.data.id} />
    </>
  );
}

export function StatisticsPage() {
  usePageGuide(TOURS.statistics);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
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
