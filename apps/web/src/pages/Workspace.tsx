/**
 * The annotation workspace (spec §12) of one project: the viewer shell with the worklist over the
 * decrypted index, the selected item's viewer from its modality plugin, and the task panel zone
 * (tasks arrive in WP-26). The selected item is in the URL (`?item=`).
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { ModalityPlugin, ViewerData } from "@yggdrasil/plugin-api";
import type { Manifest, ManifestModality } from "@yggdrasil/specs";
import { ProgressBar } from "@yggdrasil/ui";
import {
  type HangingSeries,
  HangingView,
  type SequenceName,
  ViewerSlot,
  WorkspaceShell,
} from "@yggdrasil/viewer-shell";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { assetLoader, seriesAssetsQuery } from "../data/assets.ts";
import type { ProjectIndex, StudyEntry } from "../data/projectIndex.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { registry } from "../plugins.ts";
import { type Project, projectQuery, sitesQuery } from "../projects/data.ts";
import { AccountMenu } from "../shell/Layout.tsx";
import { manifestQuery } from "../wizard/setup.ts";
import { openedManifestQuery } from "../wizard/text.ts";
import { Worklist, type WorklistView } from "../workspace/Worklist.tsx";
import { type Located, locate, progress } from "../workspace/worklist.ts";

const route = getRouteApi("/app/keys/projects/$projectId/workspace");

const messages = defineMessages({
  loading: { id: "workspace.loading", defaultMessage: "Loading the project…" },
  notFound: {
    id: "workspace.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
  back: { id: "workspace.back", defaultMessage: "Projects" },
  decrypting: { id: "workspace.decrypting", defaultMessage: "Decrypting the project index…" },
  progress: { id: "workspace.progress", defaultMessage: "Patients complete" },
  selectSeries: {
    id: "workspace.selectSeries",
    defaultMessage: "Select a study or a series in the worklist.",
  },
  noViewer: {
    id: "workspace.noViewer",
    defaultMessage: "This version of the app has no viewer for this series.",
  },
  decryptingSeries: { id: "workspace.decryptingSeries", defaultMessage: "Decrypting the series…" },
  item: { id: "workspace.item", defaultMessage: "Open item" },
  patient: { id: "workspace.patient", defaultMessage: "Patient" },
  study: { id: "workspace.study", defaultMessage: "Study" },
  series: { id: "workspace.series", defaultMessage: "Series" },
  modality: { id: "workspace.modality", defaultMessage: "Modality" },
  noItem: {
    id: "workspace.noItem",
    defaultMessage: "Nothing open. Pick a patient, study or series in the worklist.",
  },
});

const progressValue = defineMessage<{ done: number; total: number }>({
  id: "workspace.progressValue",
  defaultMessage: "{done} of {total}",
});
const imagesMessage = defineMessage<{ count: number }>({
  id: "workspace.images",
  defaultMessage: "{count, plural, one {# image} other {# images}}",
});
const unreadableAssets = defineMessage<{ count: number }>({
  id: "workspace.unreadableAssets",
  defaultMessage:
    "{count, plural, one {# image} other {# images}} of this series could not be decrypted and are not shown.",
});
const unknownPlugin = defineMessage<{ plugin: string }>({
  id: "workspace.unknownPlugin",
  defaultMessage: "This app has no modality plugin {plugin}.",
});

/** The published manifest's modality entries, by ID, with their names decrypted. */
function useEntries(project: Project): ReadonlyMap<string, ManifestModality> {
  const version = project.manifestVersion ?? 0;
  const published = useQuery({ ...manifestQuery(project.id, version), enabled: version > 0 });
  const opened = useQuery({
    ...openedManifestQuery(project.id, version, published.data?.manifest ?? ""),
    enabled: published.data !== undefined,
  });
  const text = opened.data?.text;
  return useMemo(() => {
    if (text === undefined) return new Map();
    const manifest = JSON.parse(text) as Manifest;
    return new Map(manifest.modalities.map((entry) => [entry.id, entry]));
  }, [text]);
}

/** A message centred on the viewer canvas. */
function CanvasNote({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center">
      <p role={alert ? "alert" : "status"} className="max-w-sm text-sm text-fg-muted">
        {children}
      </p>
    </div>
  );
}

function ViewerArea({
  projectId,
  index,
  located,
  entries,
}: {
  projectId: string;
  index: ProjectIndex | undefined;
  located: Located;
  entries: ReadonlyMap<string, ManifestModality>;
}) {
  const { series, study } = located;
  if (!series && study && index) {
    return (
      <StudyViewer
        key={study.id}
        projectId={projectId}
        index={index}
        study={study}
        entries={entries}
      />
    );
  }
  if (!series) {
    return (
      <CanvasNote>
        <FormattedMessage {...messages.selectSeries} />
      </CanvasNote>
    );
  }
  const plugin = registry.modality(series.plugin);
  if (!plugin) {
    return (
      <CanvasNote alert>
        <FormattedMessage {...unknownPlugin} values={{ plugin: series.plugin }} />
      </CanvasNote>
    );
  }
  return (
    <SeriesViewer
      key={series.id}
      projectId={projectId}
      seriesId={series.id}
      plugin={plugin}
      layout={entries.get(series.modality)?.layout}
    />
  );
}

/**
 * A study laid out by the hanging protocol of its first modality entry (in manifest order) that
 * has series in it (spec §5): its series of that entry, assigned to cells by sequence.
 */
function StudyViewer({
  projectId,
  index,
  study,
  entries,
}: {
  projectId: string;
  index: ProjectIndex;
  study: StudyEntry;
  entries: ReadonlyMap<string, ManifestModality>;
}) {
  const all = useMemo(() => index.seriesOf(study.id), [index, study.id]);
  const entry = [...entries.values()].find(({ id }) => all.some((s) => s.modality === id));
  const plugin = entry && registry.modality(entry.plugin);
  // A name this member could not decrypt shows as its ID.
  const sequences = useMemo(
    (): SequenceName[] =>
      (entry?.sequences ?? []).map(({ id, name }) => ({
        id,
        name: typeof name === "string" ? name : id,
      })),
    [entry],
  );
  const series = useMemo(
    (): HangingSeries[] =>
      all
        .filter((s) => s.modality === entry?.id)
        .map(({ id, meta }) => ({
          id,
          sequence: meta.sequence,
          label:
            sequences.find(({ id: sequence }) => sequence === meta.sequence)?.name ??
            meta.description ??
            id,
        })),
    [all, entry, sequences],
  );
  const select = (
    <CanvasNote>
      <FormattedMessage {...messages.selectSeries} />
    </CanvasNote>
  );
  if (!entry || !plugin) return select;
  return (
    <HangingView
      plugin={plugin}
      protocol={entry.hangingProtocol}
      series={series}
      sequences={sequences}
      renderSeries={(item, layout) => (
        <SeriesViewer
          projectId={projectId}
          seriesId={item.id}
          plugin={plugin}
          layout={layout ?? entry.layout}
        />
      )}
      fallback={select}
    />
  );
}

/** A series' viewer, once its assets are listed and their metadata decrypted. */
function SeriesViewer({
  projectId,
  seriesId,
  plugin,
  layout,
}: {
  projectId: string;
  seriesId: string;
  plugin: ModalityPlugin;
  layout: string | undefined;
}) {
  const intl = useIntl();
  const query = useQuery(seriesAssetsQuery(projectId, seriesId));
  const data = useMemo((): ViewerData | undefined => {
    if (!query.data) return undefined;
    const rows = new Map(query.data.assets.map(({ row }) => [row.id, row]));
    const loader = assetLoader(projectId);
    return {
      assets: query.data.assets.map(({ row, meta }) => ({ id: row.id, meta })),
      read: (assetId, start, end) => {
        const row = rows.get(assetId);
        if (!row) return Promise.reject(new Error(`asset ${assetId} is not in this series`));
        return loader.read(row, start, end);
      },
    };
  }, [projectId, query.data]);
  if (query.isError) {
    return <CanvasNote alert>{errorMessage(intl, query.error)}</CanvasNote>;
  }
  if (!data) {
    return (
      <CanvasNote>
        <FormattedMessage {...messages.decryptingSeries} />
      </CanvasNote>
    );
  }
  const unreadable = query.data?.unreadable.length ?? 0;
  return (
    <>
      {unreadable > 0 && (
        <p
          role="alert"
          className="absolute inset-x-0 top-0 z-10 bg-surface px-3 py-1 text-sm text-warn-fg"
          data-guide="viewer-unreadable"
        >
          <FormattedMessage {...unreadableAssets} values={{ count: unreadable }} />
        </p>
      )}
      <ViewerSlot
        plugin={plugin}
        target={{ kind: "series", id: seriesId }}
        data={data}
        layout={layout}
        fallback={
          <CanvasNote>
            <FormattedMessage {...messages.noViewer} />
          </CanvasNote>
        }
      />
    </>
  );
}

/** The task panel zone until WP-26 fills it: what is open. */
function ItemSummary({ located }: { located: Located }) {
  const intl = useIntl();
  const { patient, study, series } = located;
  if (!patient) {
    return (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.noItem} />
      </p>
    );
  }
  const rows: [string, ReactNode][] = [
    [intl.formatMessage(messages.patient), patient.meta.pseudonym],
  ];
  if (study) {
    const { label, timepoint, date } = study.meta;
    rows.push([
      intl.formatMessage(messages.study),
      [label ?? timepoint, date].filter(Boolean).join(" · "),
    ]);
  }
  if (series) {
    rows.push([intl.formatMessage(messages.series), series.meta.description ?? "—"]);
    rows.push([
      intl.formatMessage(messages.modality),
      <>
        <span className="font-mono">{series.modality}</span>
        {" · "}
        <FormattedMessage {...imagesMessage} values={{ count: series.assetCount }} />
      </>,
    ]);
  }
  return (
    <section className="flex flex-col gap-2" data-guide="item-summary">
      <h2 className="text-sm font-semibold">
        <FormattedMessage {...messages.item} />
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-fg-muted">{term}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function TopBar({
  project,
  index,
  located,
}: {
  project: Project;
  index: ProjectIndex | undefined;
  located: Located;
}) {
  const intl = useIntl();
  const { done, total } = index ? progress(index) : { done: 0, total: 0 };
  return (
    <>
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="min-w-0 shrink truncate rounded-control text-sm font-semibold outline-none hover:underline focus-visible:focus-ring"
        data-guide="workspace-project"
      >
        {project.title}
      </Link>
      {located.patient && (
        <span className="min-w-0 truncate font-mono text-sm" data-guide="workspace-patient">
          {located.patient.meta.pseudonym}
        </span>
      )}
      <div className="flex-1" />
      {index && (
        <ProgressBar
          label={intl.formatMessage(messages.progress)}
          showValue
          value={done}
          maxValue={Math.max(total, 1)}
          valueLabel={intl.formatMessage(progressValue, { done, total })}
          className="w-48 shrink-0 whitespace-nowrap max-md:hidden"
          data-guide="workspace-progress"
        />
      )}
      <AccountMenu compact />
    </>
  );
}

function Workspace({ project }: { project: Project }) {
  const intl = useIntl();
  const { item } = route.useSearch();
  const navigate = route.useNavigate();
  const index = useQuery(projectIndexQuery(project.id));
  const sites = useQuery(sitesQuery(project.id));
  const entries = useEntries(project);
  const [view, setView] = useState<WorklistView | null>(null);
  const located = index.data ? locate(index.data, item) : {};

  let worklist: ReactNode;
  if (index.isError) {
    worklist = (
      <p role="alert" className="p-3 text-sm text-error-fg">
        {errorMessage(intl, index.error)}
      </p>
    );
  } else if (!index.data) {
    worklist = (
      <p role="status" className="p-3 text-sm text-fg-muted" data-guide="worklist-loading">
        <FormattedMessage {...messages.decrypting} />
      </p>
    );
  } else {
    worklist = (
      <Worklist
        index={index.data}
        sites={sites.data ?? []}
        scopedSiteId={project.membership?.siteId ?? null}
        selected={item}
        onSelect={(id) => void navigate({ search: { item: id } })}
        view={view}
        onViewChange={setView}
        syncing={index.isFetching}
        onRefresh={() => void index.refetch()}
      />
    );
  }

  return (
    <WorkspaceShell
      header={<TopBar project={project} index={index.data} located={located} />}
      worklist={worklist}
      taskPanel={<ItemSummary located={located} />}
      undoScope={item}
    >
      <ViewerArea projectId={project.id} index={index.data} located={located} entries={entries} />
    </WorkspaceShell>
  );
}

export function WorkspacePage() {
  const intl = useIntl();
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  if (project.data) return <Workspace project={project.data} />;
  const notFound = project.error instanceof ApiError && project.error.status === 404;
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6">
      <Link
        to="/"
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      {project.isError ? (
        <p role="alert" className="text-sm text-error-fg" data-guide="project-not-found">
          {notFound ? intl.formatMessage(messages.notFound) : errorMessage(intl, project.error)}
        </p>
      ) : (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
    </main>
  );
}
