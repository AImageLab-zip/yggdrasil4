/**
 * A project's processors and jobs (spec §10), in three views kept in the URL (`view`): the
 * pipeline (what starts each processor, what it writes, what reads that; the default), the jobs
 * with their decrypted logs for every member, and the connections: registrations, tokens,
 * revoking and removing for admins, and the installation's catalog.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { Badge, Tab, TabList, TabPanel, Tabs } from "@yggdrasil/ui";
import { ListChecks, Plug, Workflow } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { JobsPanel } from "../processors/JobsPanel.tsx";
import { PipelineView, useJobCounts } from "../processors/PipelineView.tsx";
import { FullAccessBadges } from "../processors/ProcessorBadges.tsx";
import { ProcessorsPanel } from "../processors/ProcessorsPanel.tsx";
import { PROCESSOR_VIEWS, type ProcessorView } from "../processors/search.ts";
import { projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";

const route = getRouteApi("/app/keys/projects/$projectId/processors");

const messages = defineMessages({
  loading: { id: "processorsPage.loading", defaultMessage: "Loading the project…" },
  title: { id: "processorsPage.title", defaultMessage: "Processors" },
  help: {
    id: "processorsPage.help",
    defaultMessage: "Programs that read the data and write proposals, and their jobs.",
  },
  views: { id: "processorsPage.views", defaultMessage: "Processor views" },
  pipeline: { id: "processorsPage.pipeline", defaultMessage: "Pipeline" },
  jobs: { id: "processorsPage.jobs", defaultMessage: "Jobs" },
  connections: { id: "processorsPage.connections", defaultMessage: "Connections" },
  notFound: {
    id: "processorsPage.notFound",
    defaultMessage: "Project not found or no access.",
  },
});

const failedMessage = defineMessage<{ count: number }>({
  id: "processorsPage.failed",
  defaultMessage: "{count, plural, one {# failed} other {# failed}} in 7 days",
});

/** The jobs tab's mark: the last week's failures, when there are any. */
function FailedBadge({ projectId }: { projectId: string }) {
  const { counts } = useJobCounts(projectId);
  const failed = [...counts.values()].reduce((sum, c) => sum + c.failed, 0);
  if (failed === 0) return null;
  return (
    <Badge tone="error" data-guide="processors-jobs-failed">
      <FormattedMessage {...failedMessage} values={{ count: failed }} />
    </Badge>
  );
}

function Page({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId));
  const me = useQuery(meQuery);
  const intl = useIntl();
  const manifest = usePublishedManifest(project.data);
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const view: ProcessorView = search.view ?? "pipeline";
  /** Another view; `replace` for the tabs themselves, so arrow keys do not fill the history. */
  const show = (
    next: ProcessorView,
    filters: { processor?: string; status?: string } = {},
    replace = false,
  ) =>
    void navigate({
      search: (previous) => ({
        ...previous,
        ...filters,
        view: next === "pipeline" ? undefined : next,
      }),
      replace,
    });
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
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.help} />
        </p>
        {/* Processors that decrypt everything stay named here, where they are granted (spec §8). */}
        <div className="flex basis-full flex-wrap gap-1.5 empty:hidden">
          <FullAccessBadges project={project.data} />
        </div>
      </header>
      <Tabs
        selectedKey={view}
        onSelectionChange={(key) => {
          const next = PROCESSOR_VIEWS.find((v) => v === key);
          if (next) show(next, {}, true);
        }}
      >
        <TabList aria-label={intl.formatMessage(messages.views)} data-guide="processors-views">
          <Tab id="pipeline" data-guide="processors-view-pipeline">
            <Workflow aria-hidden />
            <FormattedMessage {...messages.pipeline} />
          </Tab>
          <Tab id="jobs" data-guide="processors-view-jobs">
            <ListChecks aria-hidden />
            <FormattedMessage {...messages.jobs} />
            <FailedBadge projectId={projectId} />
          </Tab>
          <Tab id="connections" data-guide="processors-view-connections">
            <Plug aria-hidden />
            <FormattedMessage {...messages.connections} />
          </Tab>
        </TabList>
        <TabPanel id="pipeline" className="pt-4">
          <PipelineView
            project={project.data}
            manifest={manifest}
            onShowJobs={(processor, failed) =>
              show("jobs", { processor, ...(failed && { status: "failed" }) })
            }
            onShowConnections={() => show("connections")}
          />
        </TabPanel>
        <TabPanel id="jobs" className="pt-4">
          <JobsPanel project={project.data} userId={me.data.id} />
        </TabPanel>
        <TabPanel id="connections" className="pt-4">
          <ProcessorsPanel project={project.data} manifest={manifest} />
        </TabPanel>
      </Tabs>
    </>
  );
}

export function ProcessorsPage() {
  usePageGuide(TOURS.processors);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex w-full max-w-[110rem] flex-col gap-4">
      <Page projectId={projectId} />
    </div>
  );
}
