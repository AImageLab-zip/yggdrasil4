/**
 * The statistics page's content (WP-82): filters, the dataset's figures, and per task its
 * progress, the agreement between its readers and each reader's figures. Everything is computed
 * here, in the browser, from what this member can decrypt; the statistics worker does the
 * counting, and nothing computed is sent to the server.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { assetPixelGeometry } from "@yggdrasil/cornerstone/labelmap";
import type { AgreementCategory } from "@yggdrasil/plugin-api";
import type { Manifest, Name, Task } from "@yggdrasil/specs";
import {
  Button,
  Cell,
  Column,
  EmptyState,
  Meter,
  ProgressBar,
  Row,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { BarChart3 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { StatTile } from "../admin/charts.tsx";
import { authorUnverified, type OpenedAnnotation, taskIdOf } from "../annotate/api.ts";
import { consensusOf, opinionsOf } from "../annotate/consensus.ts";
import { apiIo, labelmapTasks } from "../annotate/labelmaps.ts";
import { seriesAssetsQuery } from "../data/assets.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { registry } from "../plugins.ts";
import { type Project, sitesQuery } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import { BarChart, type ChartRow } from "./charts.tsx";
import { StatsWorker } from "./client.ts";
import type {
  Figure,
  Filters,
  MaskOverlap,
  Measure,
  StatsResult,
  TaskKind,
  TaskStats,
} from "./compute.ts";
import { statsInput } from "./input.ts";
import { onLoadProgress, projectAnnotationsQuery } from "./load.ts";
import { compareMasks, type MaskGroup } from "./masks.ts";

const unverifiedMessage = defineMessage<{ count: number }>({
  id: "stats.unverified",
  defaultMessage:
    "{count, plural, one {# annotation is} other {# annotations are}} left out: {count, plural, one {its author's signature does} other {their authors' signatures do}} not verify.",
});

const messages = defineMessages({
  filters: { id: "stats.filters", defaultMessage: "Filters" },
  encrypted: { id: "stats.encrypted", defaultMessage: "Encrypted name" },
  site: { id: "stats.filter.site", defaultMessage: "Site" },
  anySite: { id: "stats.filter.anySite", defaultMessage: "All sites" },
  modality: { id: "stats.filter.modality", defaultMessage: "Modality" },
  anyModality: { id: "stats.filter.anyModality", defaultMessage: "All modalities" },
  task: { id: "stats.filter.task", defaultMessage: "Task" },
  anyTask: { id: "stats.filter.anyTask", defaultMessage: "All tasks" },
  reader: { id: "stats.filter.reader", defaultMessage: "Annotator" },
  anyReader: { id: "stats.filter.anyReader", defaultMessage: "All annotators" },
  from: { id: "stats.filter.from", defaultMessage: "Annotated from" },
  to: { id: "stats.filter.to", defaultMessage: "Annotated to" },
  clear: { id: "stats.filter.clear", defaultMessage: "Clear filters" },
  loadingIndex: { id: "stats.loadingIndex", defaultMessage: "Decrypting the dataset…" },
  computing: { id: "stats.computing", defaultMessage: "Computing" },
  dataset: { id: "stats.dataset", defaultMessage: "Dataset" },
  patients: { id: "stats.patients", defaultMessage: "Patients" },
  studies: { id: "stats.studies", defaultMessage: "Studies" },
  series: { id: "stats.series", defaultMessage: "Series" },
  images: { id: "stats.images", defaultMessage: "Images" },
  bySite: { id: "stats.bySite", defaultMessage: "Patients by site" },
  byModality: { id: "stats.byModality", defaultMessage: "Series by modality" },
  byTimepoint: { id: "stats.byTimepoint", defaultMessage: "Studies by timepoint" },
  siteColumn: { id: "stats.siteColumn", defaultMessage: "Site" },
  modalityColumn: { id: "stats.modalityColumn", defaultMessage: "Modality" },
  timepointColumn: { id: "stats.timepointColumn", defaultMessage: "Timepoint" },
  noTimepoint: { id: "stats.noTimepoint", defaultMessage: "No timepoint" },
  annotations: { id: "stats.annotations", defaultMessage: "Annotations" },
  noTasks: { id: "stats.noTasks", defaultMessage: "No task matches the filters." },
  progress: { id: "stats.progress", defaultMessage: "Done" },
  agreement: { id: "stats.agreement", defaultMessage: "Agreement" },
  measure: { id: "stats.measure", defaultMessage: "Measure" },
  value: { id: "stats.value", defaultMessage: "Value" },
  items: { id: "stats.items", defaultMessage: "Items" },
  pairs: { id: "stats.pairs", defaultMessage: "Pairs of annotators" },
  readerA: { id: "stats.readerA", defaultMessage: "Annotator" },
  readerB: { id: "stats.readerB", defaultMessage: "Compared with" },
  readers: { id: "stats.readers", defaultMessage: "Annotators" },
  itemsDone: { id: "stats.itemsDone", defaultMessage: "Items done" },
  withConsensus: { id: "stats.withConsensus", defaultMessage: "With consensus" },
  median: { id: "stats.median", defaultMessage: "Median" },
  distribution: { id: "stats.distribution", defaultMessage: "Answers by label" },
  label: { id: "stats.label", defaultMessage: "Label" },
  count: { id: "stats.count", defaultMessage: "Count" },
  noMeasure: {
    id: "stats.noMeasure",
    defaultMessage: "Free text has no agreement measure.",
  },
  noShared: {
    id: "stats.noShared",
    defaultMessage: "No item has two annotators' answers yet, so there is no agreement to measure.",
  },
  undefinedValue: { id: "stats.undefined", defaultMessage: "n/a" },
  you: { id: "stats.you", defaultMessage: "You" },
  consensus: { id: "stats.consensusReader", defaultMessage: "Consensus" },
  compareMasks: { id: "stats.compareMasks", defaultMessage: "Compare masks" },
  comparingMasks: { id: "stats.comparingMasks", defaultMessage: "Reading masks" },
  masksNote: {
    id: "stats.masksNote",
    defaultMessage:
      "Mask agreement needs the masks themselves: comparing downloads and decrypts every mask of the items with two or more.",
  },
  partial: {
    id: "stats.partial",
    defaultMessage:
      "You see the others' answers to an independent task only where you submitted your own, so these figures cover those items.",
  },
  notDefinedNote: {
    id: "stats.notDefinedNote",
    defaultMessage:
      "n/a: not defined for these items (too few, or everyone gave the same answer, so chance agreement is total).",
  },
});

const measureNames: Record<Measure, MessageDescriptor> = defineMessages({
  cohen: { id: "stats.measure.cohen", defaultMessage: "Cohen's kappa" },
  fleiss: { id: "stats.measure.fleiss", defaultMessage: "Fleiss' kappa" },
  "alpha-nominal": {
    id: "stats.measure.alphaNominal",
    defaultMessage: "Krippendorff's alpha (nominal)",
  },
  "alpha-ordinal": {
    id: "stats.measure.alphaOrdinal",
    defaultMessage: "Krippendorff's alpha (ordinal)",
  },
  "alpha-interval": {
    id: "stats.measure.alphaInterval",
    defaultMessage: "Krippendorff's alpha (interval)",
  },
  icc1: { id: "stats.measure.icc1", defaultMessage: "ICC(1,1), one-way" },
  icc2: { id: "stats.measure.icc2", defaultMessage: "ICC(2,1), absolute agreement" },
  percent: { id: "stats.measure.percent", defaultMessage: "Same answer" },
  dice: { id: "stats.measure.dice", defaultMessage: "Dice" },
  iou: { id: "stats.measure.iou", defaultMessage: "IoU" },
  mean: { id: "stats.measure.mean", defaultMessage: "Mean" },
});

const kindNames: Record<TaskKind, MessageDescriptor> = defineMessages({
  nominal: { id: "stats.kind.nominal", defaultMessage: "Categories" },
  ordinal: { id: "stats.kind.ordinal", defaultMessage: "Ordered scale" },
  interval: { id: "stats.kind.interval", defaultMessage: "Numbers" },
  set: { id: "stats.kind.set", defaultMessage: "Several choices, compared option by option" },
  shape: { id: "stats.kind.shape", defaultMessage: "Shapes, compared by area" },
  mask: { id: "stats.kind.mask", defaultMessage: "Masks, compared by voxel" },
  none: { id: "stats.kind.none", defaultMessage: "Free text" },
});

const loadingMessage = defineMessage<{ count: number }>({
  id: "stats.loadingAnnotations",
  defaultMessage: "Decrypting annotations: {count, number} so far…",
});
const progressValue = defineMessage<{ done: number; total: number }>({
  id: "stats.progressValue",
  defaultMessage: "{done, number} of {total, number}",
});
const progressUnknown = defineMessage<{ done: number }>({
  id: "stats.progressUnknown",
  defaultMessage: "{done, number} done",
});
const annotatorName = defineMessage<{ n: number }>({
  id: "stats.annotator",
  defaultMessage: "Annotator {n}",
});
const processorReader = defineMessage<{ name: string }>({
  id: "stats.processor",
  defaultMessage: "Processor: {name}",
});
const summaryMessage = defineMessage<{ opinions: number; shared: number }>({
  id: "stats.taskSummary",
  defaultMessage:
    "{opinions, plural, one {# answer} other {# answers}}; {shared, plural, one {# item} other {# items}} with two or more annotators.",
});
const itemsOf = defineMessage<{ items: number }>({
  id: "stats.itemsOf",
  defaultMessage: "{items, plural, one {# item} other {# items}}",
});

function nameOf(name: Name | undefined, fallback: string): string {
  return typeof name === "string" ? name : fallback;
}

/** A figure's value, or "n/a" when it is not defined for its items. */
function formatFigure(intl: IntlShape, figure: Figure): string {
  if (figure.value === null) return intl.formatMessage(messages.undefinedValue);
  if (figure.measure === "percent") {
    return intl.formatNumber(figure.value, { style: "percent", maximumFractionDigits: 0 });
  }
  return intl.formatNumber(figure.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The figure a pair or reader row shows first: the task's main measure. */
function mainFigure(figures: readonly Figure[]): Figure | undefined {
  return figures[0];
}

/** Category display names of a task, by ID (choices, levels, labels). */
function categoryNames(task: Task, intl: IntlShape, placeholder: string): Map<string, string> {
  const type = registry.annotationType(task.type);
  const config = type?.config.validate(task.config ?? {});
  const names = new Map<string, string>();
  if (!type || !config?.ok) return names;
  const items: readonly (AgreementCategory | { id: string; name: Name })[] =
    type.labelmap?.labels(config.value) ??
    type.shape?.labels(config.value) ??
    type.agreement?.categories?.(config.value) ??
    [];
  for (const item of items) {
    const message = "message" in item ? item.message : undefined;
    names.set(
      item.id,
      item.name !== undefined
        ? nameOf(item.name, placeholder)
        : message
          ? intl.formatMessage(message)
          : item.id,
    );
  }
  return names;
}

interface ViewProps {
  readonly project: Project;
  readonly manifest: Manifest;
  readonly userId: string;
}

export function StatisticsView({ project, manifest, userId }: ViewProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const permissions = project.membership?.permissions ?? [];
  const index = useQuery(projectIndexQuery(project.id));
  const [loaded, setLoaded] = useState(0);
  useEffect(() => onLoadProgress(project.id, setLoaded), [project.id]);
  const annotations = useQuery(projectAnnotationsQuery(project.id));
  const sites = useQuery(sitesQuery(project.id));
  const members = useQuery({
    ...membersQuery(project.id),
    enabled: permissions.includes("usage.read"),
  });

  const [site, setSite] = useState("all");
  const [modality, setModality] = useState("all");
  const [taskFilter, setTaskFilter] = useState("all");
  const [reader, setReader] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const filters = useMemo<Filters>(() => {
    const day = (value: string) => (value ? Date.parse(`${value}T00:00:00Z`) : Number.NaN);
    return {
      ...(site !== "all" && { site }),
      ...(modality !== "all" && { modality }),
      ...(taskFilter !== "all" && { task: taskFilter }),
      ...(reader !== "all" && { reader }),
      ...(Number.isFinite(day(from)) && { from: day(from) }),
      ...(Number.isFinite(day(to)) && { to: day(to) }),
    };
  }, [site, modality, taskFilter, reader, from, to]);
  const filtered = Object.keys(filters).length > 0;

  // A member's revision its writer did not sign (YGG1 1.7 §6.5) is no one's opinion here.
  const unverified = useMemo(
    () => (annotations.data ?? []).filter(authorUnverified).length,
    [annotations.data],
  );
  const [masks, setMasks] = useState<readonly MaskOverlap[]>([]);
  const input = useMemo(() => {
    if (!index.data || !annotations.data) return undefined;
    return { ...statsInput(manifest, registry, annotations.data, index.data), masks };
  }, [manifest, annotations.data, index.data, masks]);

  // One worker for the page's life.
  const worker = useRef<StatsWorker | null>(null);
  useEffect(() => {
    const created = new StatsWorker();
    worker.current = created;
    return () => {
      created.terminate();
      worker.current = null;
    };
  }, []);
  const [inputVersion, setInputVersion] = useState(0);
  useEffect(() => {
    if (!input || !worker.current) return;
    let live = true;
    worker.current
      .load(input)
      .then(() => live && setInputVersion((v) => v + 1))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [input]);
  const [result, setResult] = useState<StatsResult | null>(null);
  const [computing, setComputing] = useState<{ done: number; total: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (inputVersion === 0 || !worker.current) return;
    let live = true;
    setComputing({ done: 0, total: 1 });
    worker.current
      .compute(filters, (done, total) => live && setComputing({ done, total }))
      .then((next) => {
        if (!live) return;
        setResult(next);
        setComputing(null);
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setComputing(null);
        setFailure(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [inputVersion, filters]);

  const placeholder = intl.formatMessage(messages.encrypted);
  const readerOrder = useMemo(
    () =>
      [...new Set((input?.opinions ?? []).filter((o) => !o.consensus).map((o) => o.reader))].sort(),
    [input],
  );
  const emails = useMemo(
    () => new Map((members.data ?? []).map((m) => [m.userId, m.email])),
    [members.data],
  );
  const readerName = (key: string): string => {
    if (key === "") return intl.formatMessage(messages.consensus);
    if (key === userId) return intl.formatMessage(messages.you);
    if (key.startsWith("processor:")) {
      const id = key.slice("processor:".length);
      const entry = manifest.processors?.find((p) => p.id === id);
      return intl.formatMessage(processorReader, { name: nameOf(entry?.name, id) });
    }
    return (
      emails.get(key) ??
      intl.formatMessage(annotatorName, {
        n: readerOrder.filter((r) => !r.startsWith("processor:") && r !== userId).indexOf(key) + 1,
      })
    );
  };
  const siteName = (id: string) => sites.data?.find((s) => s.id === id)?.name ?? id;
  const modalityName = (id: string) =>
    nameOf(manifest.modalities.find((m) => m.id === id)?.name, id);
  const timepointName = (id: string) =>
    id === ""
      ? intl.formatMessage(messages.noTimepoint)
      : nameOf(manifest.structure?.timepoints?.find((t) => t.id === id)?.name, id);
  const tasksById = new Map(manifest.tasks.map((task) => [task.id, task]));

  // Mask comparisons, task by task, on request.
  const [maskProgress, setMaskProgress] = useState<{
    task: string;
    done: number;
    total: number;
  } | null>(null);
  const [maskError, setMaskError] = useState<string | null>(null);
  const compare = async (taskId: string) => {
    const entry = labelmapTasks(manifest, registry).get(taskId);
    const all = annotations.data ?? [];
    if (!entry || !worker.current) return;
    // Masks of video frames (WP-87) are compared frame by frame.
    const targets = new Map<
      string,
      { target: OpenedAnnotation["row"]["target"]; frame: number | undefined }
    >();
    for (const { row } of all) {
      if (taskIdOf(row.task) === taskId && row.deletedAt === null) {
        const frame = row.frame ?? undefined;
        targets.set(`${row.target.id}#${frame ?? ""}`, { target: row.target, frame });
      }
    }
    const groups: MaskGroup[] = [];
    for (const { target, frame } of targets.values()) {
      const opinions = opinionsOf(all, taskId, target.id, frame);
      const consensus = consensusOf(all, taskId, target.id, frame);
      if (opinions.length + (consensus ? 1 : 0) < 2) continue;
      groups.push({ target, opinions, ...(consensus && { consensus }) });
    }
    setMaskError(null);
    setMaskProgress({ task: taskId, done: 0, total: groups.length });
    try {
      const io = apiIo(queryClient, project.id);
      const found = await compareMasks({
        io,
        entry,
        groups,
        geometryOf: async (group) => {
          const row = group.opinions[0]?.row ?? group.consensus?.row;
          if (!row) return null;
          if (group.target.kind === "series") {
            return index.data?.series.get(group.target.id)?.meta.geometry ?? null;
          }
          if (group.target.kind !== "asset" || !row.seriesId) return null;
          const assets = await queryClient.fetchQuery(seriesAssetsQuery(project.id, row.seriesId));
          const asset = assets.assets.find((a) => a.row.id === group.target.id);
          return asset ? assetPixelGeometry(asset.meta) : null;
        },
        overlaps: (pairs, labels) => worker.current?.overlaps(pairs, labels) ?? Promise.resolve([]),
        onProgress: (done, total) => setMaskProgress({ task: taskId, done, total }),
      });
      setMasks((previous) => [...previous.filter((m) => m.task !== taskId), ...found]);
    } catch (error) {
      setMaskError(errorMessage(intl, error));
    } finally {
      setMaskProgress(null);
    }
  };

  if (index.isError || annotations.isError) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, index.error ?? annotations.error)}
      </p>
    );
  }
  if (!index.data || !annotations.data) {
    return (
      <div
        role="status"
        className="flex flex-col gap-2 text-sm text-fg-muted"
        data-guide="stats-loading"
      >
        {!index.data ? (
          <FormattedMessage {...messages.loadingIndex} />
        ) : (
          <FormattedMessage {...loadingMessage} values={{ count: loaded }} />
        )}
        <ProgressBar isIndeterminate aria-label={intl.formatMessage(messages.computing)} />
      </div>
    );
  }

  const independentHidden =
    permissions.includes("annotations.write") &&
    !permissions.includes("annotations.review") &&
    manifest.tasks.some((task) => (task.readers ?? 1) > 1 && task.independent !== false);

  return (
    <div className="flex flex-col gap-6">
      <section
        aria-label={intl.formatMessage(messages.filters)}
        className="flex flex-wrap items-end gap-3"
        data-guide="stats-filters"
      >
        <Select
          label={intl.formatMessage(messages.site)}
          value={site}
          onChange={(key) => key !== null && setSite(String(key))}
          className="min-w-40"
        >
          {[
            <SelectItem key="all" id="all">
              {intl.formatMessage(messages.anySite)}
            </SelectItem>,
            ...(sites.data ?? []).map((s) => (
              <SelectItem key={s.id} id={s.id}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </Select>
        <Select
          label={intl.formatMessage(messages.modality)}
          value={modality}
          onChange={(key) => key !== null && setModality(String(key))}
          className="min-w-40"
        >
          {[
            <SelectItem key="all" id="all">
              {intl.formatMessage(messages.anyModality)}
            </SelectItem>,
            ...manifest.modalities.map((m) => (
              <SelectItem key={m.id} id={m.id}>
                {modalityName(m.id)}
              </SelectItem>
            )),
          ]}
        </Select>
        <Select
          label={intl.formatMessage(messages.task)}
          value={taskFilter}
          onChange={(key) => key !== null && setTaskFilter(String(key))}
          className="min-w-40"
        >
          {[
            <SelectItem key="all" id="all">
              {intl.formatMessage(messages.anyTask)}
            </SelectItem>,
            ...manifest.tasks.map((task) => (
              <SelectItem key={task.id} id={task.id}>
                {nameOf(task.name, task.id)}
              </SelectItem>
            )),
          ]}
        </Select>
        <Select
          label={intl.formatMessage(messages.reader)}
          value={reader}
          onChange={(key) => key !== null && setReader(String(key))}
          className="min-w-44"
        >
          {[
            <SelectItem key="all" id="all">
              {intl.formatMessage(messages.anyReader)}
            </SelectItem>,
            ...readerOrder.map((key) => (
              <SelectItem key={key} id={key}>
                {readerName(key)}
              </SelectItem>
            )),
          ]}
        </Select>
        <TextField
          type="date"
          label={intl.formatMessage(messages.from)}
          value={from}
          onChange={setFrom}
        />
        <TextField
          type="date"
          label={intl.formatMessage(messages.to)}
          value={to}
          onChange={setTo}
        />
        {filtered && (
          <Button
            variant="ghost"
            onPress={() => {
              setSite("all");
              setModality("all");
              setTaskFilter("all");
              setReader("all");
              setFrom("");
              setTo("");
            }}
          >
            <FormattedMessage {...messages.clear} />
          </Button>
        )}
      </section>
      {computing && (
        <ProgressBar
          label={intl.formatMessage(messages.computing)}
          value={computing.done}
          maxValue={computing.total}
          data-guide="stats-progress"
        />
      )}
      {failure && (
        <p role="alert" className="text-sm text-error-fg">
          {failure}
        </p>
      )}
      {unverified > 0 && (
        <p className="text-sm text-warn-fg" data-guide="stats-unverified">
          {intl.formatMessage(unverifiedMessage, { count: unverified })}
        </p>
      )}
      {independentHidden && (
        <p className="text-sm text-fg-muted" data-guide="stats-partial">
          <FormattedMessage {...messages.partial} />
        </p>
      )}
      {result && (
        <>
          <section className="flex flex-col gap-3" data-guide="stats-dataset">
            <h2 className="text-lg font-semibold">
              <FormattedMessage {...messages.dataset} />
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatTile
                label={intl.formatMessage(messages.patients)}
                value={intl.formatNumber(result.dataset.patients)}
              />
              <StatTile
                label={intl.formatMessage(messages.studies)}
                value={intl.formatNumber(result.dataset.studies)}
              />
              <StatTile
                label={intl.formatMessage(messages.series)}
                value={intl.formatNumber(result.dataset.series)}
              />
              <StatTile
                label={intl.formatMessage(messages.images)}
                value={intl.formatNumber(result.dataset.images)}
              />
            </div>
            <div className="grid gap-6 md:grid-cols-3">
              {(
                [
                  ["bySite", result.dataset.bySite, siteName, messages.siteColumn, 0],
                  [
                    "byModality",
                    result.dataset.byModality,
                    modalityName,
                    messages.modalityColumn,
                    2,
                  ],
                  [
                    "byTimepoint",
                    result.dataset.byTimepoint,
                    timepointName,
                    messages.timepointColumn,
                    1,
                  ],
                ] as const
              ).map(([key, counts, label, column, first]) => {
                const values = (c: (typeof counts)[number]) => [
                  c.patients,
                  c.studies,
                  c.series,
                  c.images,
                ];
                const order = [first, ...[0, 1, 2, 3].filter((i) => i !== first)];
                const names = [
                  messages.patients,
                  messages.studies,
                  messages.series,
                  messages.images,
                ];
                const rows: ChartRow[] = counts
                  .map((c) => ({
                    key: c.key || "none",
                    label: label(c.key),
                    values: order.map((i) => values(c)[i] as number),
                  }))
                  .sort((a, b) => (b.values[0] ?? 0) - (a.values[0] ?? 0));
                return (
                  <BarChart
                    key={key}
                    title={intl.formatMessage(messages[key])}
                    rows={rows}
                    columns={[
                      intl.formatMessage(column),
                      ...order.map((i) => intl.formatMessage(names[i] as MessageDescriptor)),
                    ]}
                    guide={`stats-${key}`}
                  />
                );
              })}
            </div>
          </section>
          <section className="flex flex-col gap-4" data-guide="stats-tasks">
            <h2 className="text-lg font-semibold">
              <FormattedMessage {...messages.annotations} />
            </h2>
            {result.tasks.length === 0 && (
              <EmptyState
                size="compact"
                icon={BarChart3}
                title={intl.formatMessage(messages.noTasks)}
              />
            )}
            {result.tasks.map((stats) => {
              const task = tasksById.get(stats.task);
              if (!task) return null;
              return (
                <TaskCard
                  key={stats.task}
                  task={task}
                  stats={stats}
                  categories={categoryNames(task, intl, placeholder)}
                  readerName={readerName}
                  maskProgress={maskProgress?.task === stats.task ? maskProgress : null}
                  maskBusy={maskProgress !== null}
                  maskError={maskError}
                  onCompareMasks={() => void compare(stats.task)}
                />
              );
            })}
            <p className="text-xs text-fg-muted">
              <FormattedMessage {...messages.notDefinedNote} />
            </p>
          </section>
        </>
      )}
    </div>
  );
}

interface TaskCardProps {
  readonly task: Task;
  readonly stats: TaskStats;
  readonly categories: ReadonlyMap<string, string>;
  readonly readerName: (key: string) => string;
  readonly maskProgress: { done: number; total: number } | null;
  readonly maskBusy: boolean;
  readonly maskError: string | null;
  readonly onCompareMasks: () => void;
}

function TaskCard({
  task,
  stats,
  categories,
  readerName,
  maskProgress,
  maskBusy,
  maskError,
  onCompareMasks,
}: TaskCardProps) {
  const intl = useIntl();
  const name = nameOf(task.name, task.id);
  const categoryName = (id: string) => categories.get(id) ?? id;
  const categorical = stats.kind !== "interval" && stats.kind !== "none";
  return (
    <article
      className="flex flex-col gap-4 rounded-panel border border-line bg-surface p-4"
      aria-labelledby={`stats-task-${task.id}`}
      data-guide="stats-task"
    >
      <header className="flex flex-col gap-1">
        <h3 id={`stats-task-${task.id}`} className="text-base font-semibold">
          {name}
        </h3>
        <p className="text-xs text-fg-muted">
          {intl.formatMessage(kindNames[stats.kind])} ·{" "}
          {intl.formatMessage(summaryMessage, { opinions: stats.opinions, shared: stats.shared })}
        </p>
      </header>
      <Meter
        label={intl.formatMessage(messages.progress)}
        value={stats.completed}
        maxValue={Math.max(1, stats.targets ?? stats.completed)}
        showValue
        valueLabel={
          stats.targets === null
            ? intl.formatMessage(progressUnknown, { done: stats.completed })
            : intl.formatMessage(progressValue, { done: stats.completed, total: stats.targets })
        }
        warnAt={2}
        errorAt={2}
        data-guide="stats-task-progress"
      />
      {stats.kind === "mask" && (
        <div className="flex flex-col gap-2" data-guide="stats-masks">
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.masksNote} />
          </p>
          <Button
            variant="secondary"
            className="self-start"
            isDisabled={maskBusy || (stats.maskTargets ?? 0) === 0}
            onPress={onCompareMasks}
          >
            <FormattedMessage {...messages.compareMasks} />
          </Button>
          {maskProgress && (
            <ProgressBar
              label={intl.formatMessage(messages.comparingMasks)}
              value={maskProgress.done}
              maxValue={Math.max(1, maskProgress.total)}
              showValue
            />
          )}
          {maskError && (
            <p role="alert" className="text-sm text-error-fg">
              {maskError}
            </p>
          )}
        </div>
      )}
      {stats.kind === "none" ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noMeasure} />
        </p>
      ) : stats.shared === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noShared} />
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <Table
            aria-label={`${intl.formatMessage(messages.agreement)}: ${name}`}
            data-guide="stats-agreement"
          >
            <TableHeader>
              <Column id="measure" isRowHeader>
                {intl.formatMessage(messages.measure)}
              </Column>
              <Column id="value" className="text-end">
                {intl.formatMessage(messages.value)}
              </Column>
              <Column id="items" className="text-end">
                {intl.formatMessage(messages.items)}
              </Column>
            </TableHeader>
            <TableBody items={stats.group.map((figure) => ({ id: figure.measure, figure }))}>
              {({ figure }) => (
                <Row id={figure.measure}>
                  <Cell>{intl.formatMessage(measureNames[figure.measure])}</Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {formatFigure(intl, figure)}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {intl.formatNumber(figure.items)}
                  </Cell>
                </Row>
              )}
            </TableBody>
          </Table>
          {stats.pairs.length > 0 && (
            <Table
              aria-label={`${intl.formatMessage(messages.pairs)}: ${name}`}
              data-guide="stats-pairs"
            >
              <TableHeader>
                <Column id="a" isRowHeader>
                  {intl.formatMessage(messages.readerA)}
                </Column>
                <Column id="b">{intl.formatMessage(messages.readerB)}</Column>
                {(stats.pairs[0]?.figures ?? []).map((figure) => (
                  <Column key={figure.measure} id={figure.measure} className="text-end">
                    {intl.formatMessage(measureNames[figure.measure])}
                  </Column>
                ))}
                <Column id="items" className="text-end">
                  {intl.formatMessage(messages.items)}
                </Column>
              </TableHeader>
              <TableBody items={stats.pairs.map((pair) => ({ id: `${pair.a}|${pair.b}`, pair }))}>
                {({ pair }) => (
                  <Row id={`${pair.a}|${pair.b}`}>
                    <Cell>{readerName(pair.a)}</Cell>
                    <Cell>{readerName(pair.b)}</Cell>
                    {pair.figures.map((figure) => (
                      <Cell key={figure.measure} className="text-end font-mono tabular-nums">
                        {formatFigure(intl, figure)}
                      </Cell>
                    ))}
                    <Cell className="text-end font-mono tabular-nums">
                      {intl.formatNumber(pair.figures[0]?.items ?? 0)}
                    </Cell>
                  </Row>
                )}
              </TableBody>
            </Table>
          )}
        </div>
      )}
      {stats.readers.length > 0 && (
        <Table
          aria-label={`${intl.formatMessage(messages.readers)}: ${name}`}
          data-guide="stats-readers"
        >
          <TableHeader>
            <Column id="reader" isRowHeader>
              {intl.formatMessage(messages.readerA)}
            </Column>
            <Column id="items" className="text-end">
              {intl.formatMessage(messages.itemsDone)}
            </Column>
            {stats.kind === "interval" ? (
              <Column id="median" className="text-end">
                {intl.formatMessage(messages.median)}
              </Column>
            ) : null}
            <Column id="consensus" className="text-end">
              {intl.formatMessage(messages.withConsensus)}
            </Column>
          </TableHeader>
          <TableBody items={stats.readers.map((r) => ({ id: r.reader, r }))}>
            {({ r }) => {
              const figure = mainFigure(r.withConsensus);
              return (
                <Row id={r.reader}>
                  <Cell>{readerName(r.reader)}</Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {intl.formatNumber(r.items)}
                  </Cell>
                  {stats.kind === "interval" ? (
                    <Cell className="text-end font-mono tabular-nums">
                      {r.median === undefined ? "" : intl.formatNumber(r.median)}
                    </Cell>
                  ) : null}
                  <Cell className="text-end font-mono tabular-nums">
                    {figure
                      ? `${intl.formatMessage(measureNames[figure.measure])} ${formatFigure(intl, figure)} (${intl.formatMessage(itemsOf, { items: figure.items })})`
                      : ""}
                  </Cell>
                </Row>
              );
            }}
          </TableBody>
        </Table>
      )}
      {categorical && stats.distribution.length > 0 && (
        <BarChart
          title={`${intl.formatMessage(messages.distribution)}: ${name}`}
          rows={stats.distribution.map(({ category, count }) => ({
            key: category,
            label: categoryName(category),
            values: [count, ...stats.readers.map((r) => r.distribution[category] ?? 0)],
          }))}
          columns={[
            intl.formatMessage(messages.label),
            intl.formatMessage(messages.count),
            ...stats.readers.map((r) => readerName(r.reader)),
          ]}
          guide="stats-distribution"
        />
      )}
    </article>
  );
}
