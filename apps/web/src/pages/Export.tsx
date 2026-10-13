/**
 * A project's Export page (spec §14, architecture §18), for admins only: the export workers the
 * project trusts, a new export, and the exports with their progress and links. Members without
 * `data.export` get the not-found page (and no navigation entry), as the server refuses them.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { ExportsList } from "../export/ExportsList.tsx";
import { NewExport } from "../export/NewExport.tsx";
import { WorkersPanel } from "../export/WorkersPanel.tsx";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { NotFoundInLayout } from "../shell/RouteStates.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/export");

const messages = defineMessages({
  back: { id: "exportPage.back", defaultMessage: "Back to the project" },
  title: { id: "exportPage.title", defaultMessage: "Export" },
  intro: {
    id: "exportPage.intro",
    defaultMessage:
      "Exports leave the platform as plain archives: an export worker decrypts what you choose and packages it. You can close the browser once an export has started.",
  },
  loading: { id: "exportPage.loading", defaultMessage: "Loading the project…" },
});

function Page({ projectId, snapshot }: { projectId: string; snapshot: string | undefined }) {
  const project = useQuery(projectQuery(projectId));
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
  if (!project.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  if (!project.data.membership?.permissions.includes("data.export")) return <NotFoundInLayout />;
  return (
    <>
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-col gap-1.5" data-guide="export-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
          <span className="text-fg-muted"> · {project.data.title}</span>
        </h1>
        <ProjectBadges project={project.data} />
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      <WorkersPanel project={project.data} />
      <NewExport project={project.data} manifest={manifest} snapshot={snapshot} />
      <ExportsList project={project.data} />
    </>
  );
}

export function ExportPage() {
  usePageGuide(TOURS.export);
  const { projectId } = route.useParams();
  const { snapshot } = route.useSearch();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <Page projectId={projectId} snapshot={snapshot} />
    </div>
  );
}
