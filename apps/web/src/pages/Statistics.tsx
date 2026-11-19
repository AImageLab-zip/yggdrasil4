/**
 * A project's statistics (spec §6): the dataset's figures and the annotations' (progress,
 * agreement between annotators, each annotator's figures), computed in this browser from what
 * the member can decrypt. The server cannot compute them: it never sees answers. Nothing
 * computed here is stored.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { NotFoundInLayout } from "../shell/RouteStates.tsx";
import { StatisticsView } from "../stats/StatisticsView.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/statistics");

const messages = defineMessages({
  title: { id: "statsPage.title", defaultMessage: "Statistics" },
  intro: {
    id: "statsPage.intro",
    defaultMessage: "Computed in this browser. Nothing is sent.",
  },
  loading: { id: "statsPage.loading", defaultMessage: "Loading the project…" },
});

function Page({ projectId }: { projectId: string }) {
  const { tab = "dataset" } = route.useSearch();
  const navigate = route.useNavigate();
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
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-guide="stats-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      <StatisticsView
        project={project.data}
        manifest={manifest}
        userId={me.data.id}
        tab={tab}
        onTab={(next) =>
          void navigate({
            search: (previous) => ({ ...previous, tab: next === "dataset" ? undefined : next }),
            replace: true,
          })
        }
      />
    </>
  );
}

export function StatisticsPage() {
  usePageGuide(TOURS.statistics);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex h-full w-full max-w-[120rem] flex-col gap-3">
      <Page projectId={projectId} />
    </div>
  );
}
