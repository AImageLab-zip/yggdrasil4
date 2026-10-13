/**
 * A project's Snapshots page (WP-96, spec §14), for admins only: make a dataset snapshot (a
 * frozen release, consensus applied when asked, every annotation at its revision), list the
 * snapshots with their signature checked, export one, and compare two. Members without
 * `data.export` get the not-found page, as the server refuses them.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { NotFoundInLayout } from "../shell/RouteStates.tsx";
import { CompareSnapshots } from "../snapshots/CompareSnapshots.tsx";
import { NewSnapshot } from "../snapshots/NewSnapshot.tsx";
import { SnapshotsList } from "../snapshots/SnapshotsList.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/snapshots");

const messages = defineMessages({
  back: { id: "snapshotsPage.back", defaultMessage: "Back to the project" },
  title: { id: "snapshotsPage.title", defaultMessage: "Snapshots" },
  intro: {
    id: "snapshotsPage.intro",
    defaultMessage:
      "A snapshot freezes a release of the dataset: its objects and each annotation's revision, signed by you. Export it at any time and get the same data, whatever was edited since.",
  },
  loading: { id: "snapshotsPage.loading", defaultMessage: "Loading the project…" },
});

function Page({ projectId }: { projectId: string }) {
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
      <header className="flex flex-col gap-1.5" data-guide="snapshots-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
          <span className="text-fg-muted"> · {project.data.title}</span>
        </h1>
        <ProjectBadges project={project.data} />
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      {(project.data.manifestVersion ?? 0) > 0 && <NewSnapshot project={project.data} />}
      <SnapshotsList project={project.data} />
      <CompareSnapshots project={project.data} manifest={manifest} />
    </>
  );
}

export function SnapshotsPage() {
  usePageGuide(TOURS.snapshots);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <Page projectId={projectId} />
    </div>
  );
}
