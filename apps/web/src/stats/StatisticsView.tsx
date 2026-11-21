/**
 * The statistics page's content: filters; the dataset for deep learning (counts, acquisition,
 * label prevalence and extent, annotated items by site, a split helper); the agreement between
 * annotators, always shown where the data supports a measure, concise first and with each task's
 * tables behind "Details"; and the hard examples. Sections appear when their data exists.
 * Everything is computed here, in the browser, from what this member can decrypt; the statistics
 * worker does the counting, and nothing computed is sent to the server.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { assetPixelGeometry } from "@yggdrasil/cornerstone/labelmap";
import type { AgreementCategory } from "@yggdrasil/plugin-api";
import type { Manifest, Name, Task } from "@yggdrasil/specs";
import {
  Badge,
  Button,
  Cell,
  Column,
  cn,
  DateField,
  EmptyState,
  ProgressBar,
  Row,
  Select,
  SelectItem,
  Tab,
  TabList,
  Table,
  TableBody,
  TableHeader,
  TabPanel,
  Tabs,
} from "@yggdrasil/ui";
import {
  BarChart3,
  Database,
  type LucideIcon,
  NotebookText,
  Scale,
  Tags,
  Timer,
} from "lucide-react";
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
import { dismissalCountsQuery } from "../annotate/dismissed.ts";
import { apiIo, labelmapTasks } from "../annotate/labelmaps.ts";
import { assistOffered, randomisedTasks } from "../annotate/research.ts";
import { seriesAssetsQuery } from "../data/assets.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { registry } from "../plugins.ts";
import { type Project, sitesQuery } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import { notesQuery, type SnapshotRow, snapshotsQuery } from "../snapshots/api.ts";
import { SnapshotOption } from "../snapshots/SnapshotOption.tsx";
import { BarChart, type ChartRow } from "./charts.tsx";
import { StatsWorker } from "./client.ts";
import type {
  DatasetRows,
  Figure,
  Filters,
  MaskExtent,
  MaskOverlap,
  Measure,
  ResearchInput,
  StatsResult,
  TaskKind,
  TaskStats,
} from "./compute.ts";
import { effortStats, ownLogQuery, projectLogQuery } from "./effort.ts";
import {
  correctionPlace,
  dismissals,
  finalCorrections,
  knownAnswerOf,
  repeatsOf,
  snapshotRows,
  statsInput,
} from "./input.ts";
import { onLoadProgress, projectAnnotationsQuery, snapshotStatsQuery } from "./load.ts";
import { compareMasks, type MaskGroup } from "./masks.ts";
import { type MethodsFacts, MethodsSection, type MethodsTask, MIN_ITEMS } from "./methods.tsx";
import { CorrectionsSection, EffortSection, HumanAiSection } from "./research.tsx";
import {
  CoverageTable,
  HardExamples,
  type ItemRef,
  LabelTables,
  SplitHelper,
  unitText,
} from "./sections.tsx";
import { STATS_TABS, type StatsTab } from "./tabs.ts";

const unverifiedMessage = defineMessage<{ count: number }>({
  id: "stats.unverified",
  defaultMessage:
    "{count, plural, one {# annotation} other {# annotations}} left out: author not verified.",
});

const leftOutMessage = defineMessage<{ count: number }>({
  id: "stats.snapshotLeftOut",
  defaultMessage:
    "{count, plural, one {# annotation} other {# annotations}} left out (unverified).",
});

/** A placeholder for the snapshot query while none is chosen (never fetched). */
const NO_SNAPSHOT = {
  id: "00000000-0000-7000-8000-000000000000",
  notes: { id: "00000000-0000-7000-8000-000000000000", epoch: 0, enc: "" },
} as SnapshotRow;

const tabMessages = defineMessages({
  dataset: { id: "stats.tab.dataset", defaultMessage: "Dataset" },
  labels: { id: "stats.tab.labels", defaultMessage: "Labels" },
  agreement: { id: "stats.tab.agreement", defaultMessage: "Agreement" },
  effort: { id: "stats.tab.effort", defaultMessage: "Effort" },
  methods: { id: "stats.tab.methods", defaultMessage: "Methods" },
});

const tabIcons: Record<StatsTab, LucideIcon> = {
  dataset: Database,
  labels: Tags,
  agreement: Scale,
  effort: Timer,
  methods: NotebookText,
};

/** A tab's panel: what is left of the window, scrolling on its own. */
const TAB_PANEL = "flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pe-1 data-inert:hidden";

const messages = defineMessages({
  tabs: { id: "stats.tabs", defaultMessage: "Statistics views" },
  noEffort: {
    id: "stats.noEffort",
    defaultMessage: "No reading times yet.",
  },
  noEffortNext: {
    id: "stats.noEffortNext",
    defaultMessage:
      "Effort is measured from the process log: annotation sessions appear here once readers work on tasks that record it.",
  },
  noEffortOwn: {
    id: "stats.noEffortOwn",
    defaultMessage: "Your own reading times appear here once you annotate.",
  },
  effortRestricted: {
    id: "stats.effortRestricted",
    defaultMessage:
      "Reading times are shown to the project's admins and to each reader for their own work.",
  },
  filters: { id: "stats.filters", defaultMessage: "Filters" },
  tooFew: { id: "stats.tooFew", defaultMessage: "Too few items" },
  source: { id: "stats.source", defaultMessage: "Data" },
  sourceCurrent: { id: "stats.sourceCurrent", defaultMessage: "Annotations as they stand" },
  loadingSnapshot: {
    id: "stats.loadingSnapshot",
    defaultMessage: "Verifying snapshot…",
  },
  interval: { id: "stats.interval", defaultMessage: "95% CI" },
  encrypted: { id: "stats.encrypted", defaultMessage: "Encrypted name" },
  site: { id: "stats.filter.site", defaultMessage: "Site" },
  anySite: { id: "stats.filter.anySite", defaultMessage: "All sites" },
  modality: { id: "stats.filter.modality", defaultMessage: "Modality" },
  anyModality: { id: "stats.filter.anyModality", defaultMessage: "All modalities" },
  task: { id: "stats.filter.task", defaultMessage: "Task" },
  anyTask: { id: "stats.filter.anyTask", defaultMessage: "All tasks" },
  reader: { id: "stats.filter.reader", defaultMessage: "Reader" },
  anyReader: { id: "stats.filter.anyReader", defaultMessage: "All readers" },
  from: { id: "stats.filter.from", defaultMessage: "Annotated from" },
  to: { id: "stats.filter.to", defaultMessage: "Annotated to" },
  clear: { id: "stats.filter.clear", defaultMessage: "Clear filters" },
  loadingIndex: { id: "stats.loadingIndex", defaultMessage: "Decrypting the dataset…" },
  loadingLog: { id: "stats.loadingLog", defaultMessage: "Decrypting log…" },
  computing: { id: "stats.computing", defaultMessage: "Computing" },
  dataset: { id: "stats.datasetForLearning", defaultMessage: "Dataset for deep learning" },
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
  byScanner: { id: "stats.byScanner", defaultMessage: "Series by scanner" },
  bySpacing: { id: "stats.bySpacing", defaultMessage: "Series by pixel spacing (mm)" },
  byThickness: { id: "stats.byThickness", defaultMessage: "Series by slice thickness (mm)" },
  scannerColumn: { id: "stats.scannerColumn", defaultMessage: "Scanner" },
  spacingColumn: { id: "stats.spacingColumn", defaultMessage: "Pixel spacing (mm)" },
  thicknessColumn: { id: "stats.thicknessColumn", defaultMessage: "Slice thickness (mm)" },
  notRecorded: { id: "stats.notRecorded", defaultMessage: "Not recorded" },
  between: { id: "stats.between", defaultMessage: "Agreement between readers" },
  noTasks: { id: "stats.noTasks", defaultMessage: "No matches" },
  agreement: { id: "stats.agreement", defaultMessage: "Agreement" },
  details: { id: "stats.details", defaultMessage: "Details" },
  region: { id: "stats.region", defaultMessage: "Region" },
  measure: { id: "stats.measure", defaultMessage: "Measure" },
  value: { id: "stats.value", defaultMessage: "Value" },
  items: { id: "stats.items", defaultMessage: "Items" },
  pairs: { id: "stats.pairs", defaultMessage: "Pairs of readers" },
  readerA: { id: "stats.readerA", defaultMessage: "Reader" },
  readerB: { id: "stats.readerB", defaultMessage: "Compared with" },
  readers: { id: "stats.readers", defaultMessage: "Readers" },
  itemsDone: { id: "stats.itemsDone", defaultMessage: "Items done" },
  withConsensus: { id: "stats.withConsensus", defaultMessage: "With consensus" },
  median: { id: "stats.median", defaultMessage: "Median" },
  distribution: { id: "stats.distribution", defaultMessage: "Answers by label" },
  label: { id: "stats.label", defaultMessage: "Label" },
  count: { id: "stats.count", defaultMessage: "Count" },
  noMeasure: {
    id: "stats.noMeasure",
    defaultMessage: "No agreement measure for this type.",
  },
  noShared: {
    id: "stats.noShared",
    defaultMessage: "Needs two readers on one item.",
  },
  needsMasks: {
    id: "stats.needsMasks",
    defaultMessage: "Needs masks: Compare masks below.",
  },
  undefinedValue: { id: "stats.undefined", defaultMessage: "n/a" },
  you: { id: "stats.you", defaultMessage: "You" },
  consensus: { id: "stats.consensusReader", defaultMessage: "Consensus" },
  compareMasks: { id: "stats.compareMasks", defaultMessage: "Compare masks" },
  comparingMasks: { id: "stats.comparingMasks", defaultMessage: "Reading masks" },
  masksNote: {
    id: "stats.masksNote",
    defaultMessage: "Mask agreement needs every mask downloaded and decrypted.",
  },
  partial: {
    id: "stats.partial",
    defaultMessage: "Covers only items you submitted.",
  },
  notDefinedNote: {
    id: "stats.notDefinedNote",
    defaultMessage: "n/a: not defined (too few items or identical answers).",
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
  distance: { id: "stats.measure.distance", defaultMessage: "Mean distance" },
  mean: { id: "stats.measure.mean", defaultMessage: "Mean" },
});

const kindNames: Record<TaskKind, MessageDescriptor> = defineMessages({
  nominal: { id: "stats.kind.nominal", defaultMessage: "Categories" },
  ordinal: { id: "stats.kind.ordinal", defaultMessage: "Ordered scale" },
  interval: { id: "stats.kind.interval", defaultMessage: "Numbers" },
  set: { id: "stats.kind.set", defaultMessage: "Multiple choice, per option" },
  shape: { id: "stats.kind.shape", defaultMessage: "Shapes, compared by area" },
  mask: { id: "stats.kind.mask", defaultMessage: "Masks, compared by voxel" },
  overlap: { id: "stats.kind.overlap", defaultMessage: "Compared by overlap" },
  distance: { id: "stats.kind.distance", defaultMessage: "Positions, compared by distance" },
  none: { id: "stats.kind.none", defaultMessage: "Not compared" },
});

const loadingMessage = defineMessage<{ count: number }>({
  id: "stats.loadingAnnotations",
  defaultMessage: "Decrypting… {count, number}",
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
  defaultMessage: "Reader {n}",
});
const processorReader = defineMessage<{ name: string }>({
  id: "stats.processor",
  defaultMessage: "Processor: {name}",
});
const summaryMessage = defineMessage<{ opinions: number; shared: number }>({
  id: "stats.taskSummary",
  defaultMessage:
    "{opinions, plural, one {# answer} other {# answers}}; {shared, plural, one {# item} other {# items}} with 2+ readers",
});
const doneMessage = defineMessage<{ progress: string }>({
  id: "stats.done",
  defaultMessage: "Done: {progress}",
});
const imageOf = defineMessage<{ series: string }>({
  id: "stats.imageOf",
  defaultMessage: "{series}, one image",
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
  if (figure.measure === "distance") {
    const unit = unitText(intl, figure.unit);
    const value = intl.formatNumber(figure.value, { maximumFractionDigits: 2 });
    return unit === "" ? value : `${value} ${unit}`;
  }
  return intl.formatNumber(figure.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** A figure's 95% confidence interval ("0.12 – 0.54"), or empty when it has none. */
function intervalOf(intl: IntlShape, figure: Figure): string {
  if (figure.low === undefined || figure.high === undefined) return "";
  return `${formatFigure(intl, { ...figure, value: figure.low })} – ${formatFigure(intl, {
    ...figure,
    value: figure.high,
  })}`;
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
  /** The tab on screen, and the change of it (the page keeps it in the URL). */
  readonly tab: StatsTab;
  readonly onTab: (tab: StatsTab) => void;
}

export function StatisticsView({ project, manifest, userId, tab, onTab }: ViewProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const permissions = project.membership?.permissions ?? [];
  const index = useQuery(projectIndexQuery(project.id));
  const [loaded, setLoaded] = useState(0);
  useEffect(() => onLoadProgress(project.id, setLoaded), [project.id]);
  const annotations = useQuery(projectAnnotationsQuery(project.id));
  // Admins may compute the figures on a sealed snapshot instead (for a methods paragraph).
  const canSnapshot = permissions.includes("data.export");
  const snapshots = useQuery({ ...snapshotsQuery(project.id), enabled: canSnapshot });
  const sealedSnapshots = (snapshots.data ?? []).filter((row) => row.sealed !== null);
  const [source, setSource] = useState("current");
  const sourceRow = sealedSnapshots.find((row) => row.id === source);
  const snapshot = useQuery({
    ...snapshotStatsQuery(project.id, sourceRow ?? NO_SNAPSHOT),
    enabled: sourceRow !== undefined,
  });
  const opened = sourceRow ? snapshot.data?.annotations : annotations.data;
  const snapshotName = useQuery({
    ...notesQuery(project.id, sourceRow ?? NO_SNAPSHOT),
    enabled: sourceRow !== undefined,
  });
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
  const unverified = useMemo(() => (opened ?? []).filter(authorUnverified).length, [opened]);
  const [masks, setMasks] = useState<readonly MaskOverlap[]>([]);
  const [maskExtents, setMaskExtents] = useState<readonly MaskExtent[]>([]);
  // Comparisons read so far belong to the data they were read from.
  const objects = snapshot.data?.objects;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the data source changes
  useEffect(() => {
    setMasks([]);
    setMaskExtents([]);
  }, [source]);
  const base = useMemo(() => {
    if (!index.data || !opened) return undefined;
    const made = statsInput(manifest, registry, opened, index.data);
    // A snapshot's dataset is the patients, studies and series it names.
    return objects ? { ...made, dataset: snapshotRows(made.dataset, objects) } : made;
  }, [manifest, opened, index.data, objects]);
  // Randomised AI help: whether it was offered on each annotated item (the workspace's hash).
  const [arms, setArms] = useState<ResearchInput["arms"]>([]);
  useEffect(() => {
    const randomised = randomisedTasks(manifest);
    if (randomised.length === 0 || !opened) {
      setArms([]);
      return;
    }
    let live = true;
    void Promise.all(
      randomised.map(async (task) => {
        const targets = [
          ...new Set(
            opened
              .filter(
                ({ row }) => taskIdOf(row.task) === task.id && row.target.kind !== "annotation",
              )
              .map(({ row }) => row.target.id),
          ),
        ];
        return {
          task: task.id,
          targets: await Promise.all(
            targets.map(async (target) => ({
              target,
              offered: await assistOffered(project.id, task, target),
            })),
          ),
        };
      }),
    ).then((found) => live && setArms(found));
    return () => {
      live = false;
    };
  }, [manifest, opened, project.id]);
  // How many members dismissed each processor proposal (members who read usage).
  const dismissalCounts = useQuery({
    ...dismissalCountsQuery(project.id),
    enabled: permissions.includes("usage.read"),
  });
  const dismissed = useMemo(
    () => (dismissalCounts.data && opened ? dismissals(opened, dismissalCounts.data) : undefined),
    [dismissalCounts.data, opened],
  );
  const input = useMemo(
    () =>
      base
        ? {
            ...base,
            masks,
            maskExtents,
            ...(base.research && {
              research: {
                ...base.research,
                arms,
                ...(dismissed && { dismissals: dismissed }),
              },
            }),
          }
        : undefined,
    [base, masks, maskExtents, arms, dismissed],
  );
  // The process log: the annotation effort, everyone's for admins who export, else a member's
  // own (the server gives them their sessions' batches only; the page keeps their visits only).
  const ownEffort = !canSnapshot && permissions.includes("annotations.write");
  const projectLog = useQuery({ ...projectLogQuery(project.id), enabled: canSnapshot });
  const ownLog = useQuery({ ...ownLogQuery(project.id), enabled: ownEffort });
  const log = ownEffort ? ownLog : projectLog;
  const effort = useMemo(() => {
    if (!log.data || log.data.visits.length === 0) return undefined;
    const data = index.data;
    const visits = ownEffort
      ? log.data.visits.filter((visit) => visit.reader === userId)
      : log.data.visits;
    if (visits.length === 0) return undefined;
    return effortStats(visits, filters, {
      siteOf: (patient) => data?.patients.get(patient)?.siteId,
      modalityOf: (series) => data?.series.get(series)?.modality,
      levels: new Map(manifest.tasks.map((task) => [task.id, task.level])),
      arms,
    });
  }, [log.data, ownEffort, userId, index.data, filters, manifest, arms]);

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
  const taskName = (id: string) => nameOf(tasksById.get(id)?.name, id);
  const recorded = (key: string) => (key === "" ? intl.formatMessage(messages.notRecorded) : key);
  const categoryMaps = useMemo(
    () => new Map(manifest.tasks.map((task) => [task.id, categoryNames(task, intl, placeholder)])),
    [manifest, intl, placeholder],
  );
  const categoryName = (task: string, id: string) => categoryMaps.get(task)?.get(id) ?? id;
  // Where each annotated target is, to name it and link it in the hard examples.
  const targetRows = useMemo(() => {
    const map = new Map<string, { kind: string; series: string | null }>();
    for (const { row } of opened ?? []) {
      map.set(row.target.id, { kind: row.target.kind, series: row.seriesId });
    }
    return map;
  }, [opened]);
  const itemOf = (target: string): ItemRef => {
    const where = targetRows.get(target);
    const data = index.data;
    const pseudonym = (patient: string | undefined) =>
      (patient && data?.patients.get(patient)?.meta.pseudonym) || placeholder;
    const seriesName = (id: string) => {
      const series = data?.series.get(id);
      const study = series ? data?.studies.get(series.studyId) : undefined;
      return [
        pseudonym(study?.patientId),
        series && modalityName(series.modality),
        series?.meta.description,
      ]
        .filter(Boolean)
        .join(" · ");
    };
    if (where?.kind === "patient") return { name: pseudonym(target), search: { item: target } };
    if (where?.kind === "study") {
      const study = data?.studies.get(target);
      return {
        name: `${pseudonym(study?.patientId)} · ${timepointName(study?.meta.timepoint ?? "")}`,
        search: { item: target },
      };
    }
    if (where?.kind === "series") return { name: seriesName(target), search: { item: target } };
    if (where?.kind === "asset" && where.series) {
      return {
        name: intl.formatMessage(imageOf, { series: seriesName(where.series) }),
        search: { item: where.series, asset: target },
      };
    }
    return { name: intl.formatMessage(messages.region) };
  };
  // The split helper's rows: the dataset under the site and modality filters.
  const splitRows = useMemo((): DatasetRows | undefined => {
    const rows = input?.dataset;
    if (!rows) return undefined;
    const site = (row: { site: string }) => !filters.site || row.site === filters.site;
    const series = rows.series.filter(
      (row) => site(row) && (!filters.modality || row.modality === filters.modality),
    );
    const withSeries = filters.modality ? new Set(series.map((row) => row.patient)) : undefined;
    const patients = rows.patients.filter(
      (row) => site(row) && (!withSeries || withSeries.has(row.id)),
    );
    const kept = new Set(patients.map((row) => row.id));
    return {
      patients,
      studies: rows.studies.filter((row) => kept.has(row.patient)),
      series,
    };
  }, [input?.dataset, filters.site, filters.modality]);

  // Mask comparisons, task by task, on request.
  const [maskProgress, setMaskProgress] = useState<{
    task: string;
    done: number;
    total: number;
  } | null>(null);
  const [maskError, setMaskError] = useState<string | null>(null);
  const compare = async (taskId: string) => {
    const entry = labelmapTasks(manifest, registry).get(taskId);
    const all = opened ?? [];
    if (!entry || !worker.current) return;
    // Masks of video frames are compared frame by frame.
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
    const corrections = finalCorrections(all);
    for (const { target, frame } of targets.values()) {
      const opinions = opinionsOf(all, taskId, target.id, frame);
      const consensus = consensusOf(all, taskId, target.id, frame);
      const correction = corrections.get(correctionPlace(taskId, target.id, frame));
      const reference = knownAnswerOf(all, taskId, target.id, frame);
      const repeats = repeatsOf(all, taskId, target.id, frame);
      if (opinions.length + (consensus ? 1 : 0) === 0) continue;
      groups.push({
        target,
        ...(frame !== undefined && { frame }),
        opinions,
        ...(consensus && { consensus }),
        ...(correction && { correction }),
        ...(reference && { reference }),
        ...(repeats.length > 0 && { repeats }),
      });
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
        count: (masks, pairs, labels) =>
          worker.current?.masks(masks, pairs, labels) ??
          Promise.resolve({ counts: [], overlaps: [] }),
        onProgress: (done, total) => setMaskProgress({ task: taskId, done, total }),
      });
      setMasks((previous) => [...previous.filter((m) => m.task !== taskId), ...found.overlaps]);
      setMaskExtents((previous) => [
        ...previous.filter((m) => m.task !== taskId),
        ...found.extents,
      ]);
    } catch (error) {
      setMaskError(errorMessage(intl, error));
    } finally {
      setMaskProgress(null);
    }
  };

  const sourceSelect = () => (
    <Select
      label={intl.formatMessage(messages.source)}
      value={source}
      onChange={(key) => key !== null && setSource(String(key))}
      className="w-52"
      data-guide="stats-source"
    >
      {[
        <SelectItem key="current" id="current">
          {intl.formatMessage(messages.sourceCurrent)}
        </SelectItem>,
        ...sealedSnapshots.map((row) => (
          <SelectItem key={row.id} id={row.id} textValue={row.id}>
            <SnapshotOption project={project} row={row} />
          </SelectItem>
        )),
      ]}
    </Select>
  );
  // What the methods paragraph and dataset card say, from the figures shown.
  const methodsFacts = (computed: StatsResult): MethodsFacts => {
    const ruleOf = new Map((input?.tasks ?? []).map((task) => [task.id, task.rule]));
    const tasks: MethodsTask[] = computed.tasks.flatMap((stats) => {
      const task = tasksById.get(stats.task);
      if (!task) return [];
      const confidence = manifest.tasks.find((t) => t.confidenceOf === task.id);
      const keys = stats.readers.map(({ reader }) => reader);
      const humanAi = computed.humanAi?.find((entry) => entry.task === task.id);
      return [
        {
          task,
          name: taskName(task.id),
          stats,
          rule: ruleOf.get(task.id) ?? "majority-vote",
          annotators: keys.filter((key) => !key.startsWith("processor:")).length,
          processors: keys
            .filter((key) => key.startsWith("processor:"))
            .map((key) => {
              const id = key.slice("processor:".length);
              return nameOf(manifest.processors?.find((p) => p.id === id)?.name, id);
            }),
          ...(confidence && { confidence: taskName(confidence.id) }),
          ...(humanAi &&
            humanAi.repeat.length > 0 && {
              repeat: {
                figures: humanAi.repeat.flatMap(({ figures }) => figures.slice(0, 1)),
                items: humanAi.repeatTargets,
              },
            }),
        },
      ];
    });
    return {
      title: project.title,
      source:
        sourceRow && snapshot.data
          ? {
              kind: "snapshot",
              name: snapshotName.data?.name ?? sourceRow.id.slice(0, 8),
              sealed: snapshot.data.sealed,
              consensus: snapshot.data.consensus,
            }
          : { kind: "current", at: annotations.dataUpdatedAt || Date.now() },
      filtered,
      dataset: computed.dataset,
      tasks,
      siteName,
      modalityName,
      categoryName,
      measureName: (measure) => intl.formatMessage(measureNames[measure]),
      figureText: (figure) => formatFigure(intl, figure),
      // The project's effort: never a member's own alone.
      ...(effort &&
        !ownEffort &&
        effort.median !== null && {
          effort: {
            visits: effort.visits,
            readers: effort.readers.length,
            median: effort.median,
            tasks: effort.tasks.map((t) => ({
              name: taskName(t.task),
              visits: t.visits,
              readers: t.readers,
              median: t.median,
              edits: t.edits,
              strokes: t.strokes,
            })),
          },
        }),
    };
  };
  const sourceError = sourceRow ? snapshot.error : annotations.error;
  if (index.isError || sourceError) {
    return (
      <div className="flex flex-col gap-3">
        {canSnapshot && sealedSnapshots.length > 0 && sourceSelect()}
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, index.error ?? sourceError)}
        </p>
      </div>
    );
  }
  if (!index.data || !opened) {
    return (
      <div
        role="status"
        className="flex flex-col gap-2 text-sm text-fg-muted"
        data-guide="stats-loading"
      >
        {canSnapshot && sealedSnapshots.length > 0 && sourceSelect()}
        {!index.data ? (
          <FormattedMessage {...messages.loadingIndex} />
        ) : sourceRow ? (
          <FormattedMessage {...messages.loadingSnapshot} />
        ) : (
          <FormattedMessage {...loadingMessage} values={{ count: loaded }} />
        )}
        <ProgressBar isIndeterminate aria-label={intl.formatMessage(messages.computing)} />
      </div>
    );
  }

  const independentHidden =
    permissions.includes("annotations.write") &&
    !permissions.includes("annotations.consensus") &&
    manifest.tasks.some((task) => (task.readers ?? 1) > 1 && task.independent !== false);

  // The filters and their state lines sit under the tab row (as on every tabbed page); before
  // the first result there is no tab row, and they head the page.
  const filterBar = (
    <>
      <section
        aria-label={intl.formatMessage(messages.filters)}
        className="flex flex-wrap items-end gap-2 rounded-panel border border-line bg-surface p-3"
        data-guide="stats-filters"
      >
        {canSnapshot && sealedSnapshots.length > 0 && sourceSelect()}
        <Select
          label={intl.formatMessage(messages.site)}
          value={site}
          onChange={(key) => key !== null && setSite(String(key))}
          className="min-w-36 max-w-64"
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
          className="min-w-36 max-w-64"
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
          className="min-w-36 max-w-64"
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
          className="min-w-36 max-w-64"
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
        <DateField
          className="w-36"
          label={intl.formatMessage(messages.from)}
          value={from}
          onChange={setFrom}
        />
        <DateField
          className="w-36"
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
      {sourceRow && (snapshot.data?.leftOut ?? 0) > 0 && (
        <p className="text-sm text-warn-fg">
          {intl.formatMessage(leftOutMessage, { count: snapshot.data?.leftOut ?? 0 })}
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
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {!result && filterBar}
      {result && (
        <Tabs
          selectedKey={tab}
          onSelectionChange={(key) => {
            const next = STATS_TABS.find((t) => t === key);
            if (next) onTab(next);
          }}
          className="min-h-0 flex-1"
        >
          <TabList aria-label={intl.formatMessage(messages.tabs)} data-guide="stats-tabs">
            {STATS_TABS.map((id) => {
              const Icon = tabIcons[id];
              return (
                <Tab key={id} id={id} data-guide={`stats-tab-${id}`}>
                  <Icon aria-hidden />
                  {intl.formatMessage(tabMessages[id])}
                </Tab>
              );
            })}
          </TabList>
          <div className="flex flex-col gap-3 pt-3">{filterBar}</div>
          <TabPanel id="dataset" className={TAB_PANEL} shouldForceMount>
            <section className="flex flex-col gap-4" data-guide="stats-dataset">
              <h2 className="sr-only">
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
                    ["byScanner", result.dataset.byScanner, recorded, messages.scannerColumn, 2],
                    ["bySpacing", result.dataset.bySpacing, recorded, messages.spacingColumn, 2],
                    [
                      "byThickness",
                      result.dataset.byThickness,
                      recorded,
                      messages.thicknessColumn,
                      2,
                    ],
                  ] as const
                )
                  // Acquisition charts only where some series records it.
                  .filter(([, counts]) => counts.some((c) => c.key !== "") || counts.length === 0)
                  .map(([key, counts, label, column, first]) => {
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
                      .sort(
                        key === "bySpacing" || key === "byThickness"
                          ? byValue
                          : (a, b) => (b.values[0] ?? 0) - (a.values[0] ?? 0),
                      );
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
          </TabPanel>
          <TabPanel id="labels" className={TAB_PANEL} shouldForceMount>
            <section className="flex flex-col gap-4" data-guide="stats-labels-tab">
              <LabelTables tasks={result.tasks} taskName={taskName} categoryName={categoryName} />
              <CoverageTable tasks={result.tasks} taskName={taskName} siteName={siteName} />
              {splitRows && (
                <SplitHelper
                  rows={splitRows}
                  pseudonymOf={(id) => index.data?.patients.get(id)?.meta.pseudonym ?? ""}
                  siteName={siteName}
                  fileName={`${project.slug}-split.csv`}
                />
              )}
            </section>
            <HardExamples
              projectId={project.id}
              tasks={result.tasks}
              taskName={taskName}
              categoryName={categoryName}
              itemOf={itemOf}
            />
          </TabPanel>
          <TabPanel id="agreement" className={TAB_PANEL} shouldForceMount>
            <section className="flex flex-col gap-4" data-guide="stats-tasks">
              <h2 className="sr-only">
                <FormattedMessage {...messages.between} />
              </h2>
              {result.tasks.length === 0 ? (
                <EmptyState
                  size="compact"
                  icon={BarChart3}
                  title={intl.formatMessage(messages.noTasks)}
                />
              ) : (
                <AgreementSummary tasks={result.tasks} taskName={taskName} />
              )}
              <div className="grid items-start gap-4 xl:grid-cols-2">
                {result.tasks.map((stats) => {
                  const task = tasksById.get(stats.task);
                  if (!task) return null;
                  return (
                    <TaskCard
                      key={stats.task}
                      task={task}
                      stats={stats}
                      categoryName={(id) => categoryName(stats.task, id)}
                      readerName={readerName}
                      maskProgress={maskProgress?.task === stats.task ? maskProgress : null}
                      maskBusy={maskProgress !== null}
                      maskError={maskError}
                      onCompareMasks={() => void compare(stats.task)}
                    />
                  );
                })}
              </div>
              <p className="text-xs text-fg-muted">
                <FormattedMessage {...messages.notDefinedNote} />
              </p>
            </section>
            <HumanAiSection
              tasks={result.humanAi ?? []}
              taskName={taskName}
              readerName={readerName}
              measureName={(figure) => intl.formatMessage(measureNames[figure.measure])}
              figureText={(figure) => formatFigure(intl, figure)}
              levelName={(task, level) => {
                const rating = manifest.tasks.find((t) => t.confidenceOf === task);
                return rating ? categoryName(rating.id, level) : level;
              }}
            />
            <CorrectionsSection
              tasks={result.corrections ?? []}
              taskName={taskName}
              readerName={readerName}
              measureName={(figure) => intl.formatMessage(measureNames[figure.measure])}
              figureText={(figure) => formatFigure(intl, figure)}
            />
          </TabPanel>
          <TabPanel id="effort" className={TAB_PANEL} shouldForceMount>
            {log.isPending && canSnapshot && (
              <p role="status" className="text-sm text-fg-muted">
                <FormattedMessage {...messages.loadingLog} />
              </p>
            )}
            {log.isError && (
              <p role="alert" className="text-sm text-error-fg">
                {errorMessage(intl, log.error)}
              </p>
            )}
            {!canSnapshot && !ownEffort ? (
              <EmptyState
                size="compact"
                icon={BarChart3}
                title={intl.formatMessage(messages.noEffort)}
                description={intl.formatMessage(messages.effortRestricted)}
                data-guide="stats-effort-restricted"
              />
            ) : (
              log.isSuccess &&
              !effort && (
                <EmptyState
                  size="compact"
                  icon={BarChart3}
                  title={intl.formatMessage(messages.noEffort)}
                  description={intl.formatMessage(
                    ownEffort ? messages.noEffortOwn : messages.noEffortNext,
                  )}
                  data-guide="stats-effort-empty"
                />
              )
            )}
            {effort && log.data && (
              <EffortSection
                stats={effort}
                log={log.data}
                taskName={taskName}
                readerName={readerName}
                own={ownEffort}
              />
            )}
          </TabPanel>
          <TabPanel id="methods" className={TAB_PANEL} shouldForceMount>
            <MethodsSection
              facts={methodsFacts(result)}
              fileName={`${project.slug}-dataset-card.md`}
              project={project}
            />
          </TabPanel>
        </Tabs>
      )}
    </div>
  );
}

/** What a task's agreement figure needs when it has none; undefined when it has one. */
function missingFigure(stats: TaskStats): MessageDescriptor | undefined {
  if (stats.kind === "none") return messages.noMeasure;
  if (stats.shared === 0) return messages.noShared;
  if (stats.kind === "mask" && (stats.group[0]?.items ?? 0) === 0) return messages.needsMasks;
  return undefined;
}

/** Every task's main agreement figure, or what it needs, in one table. */
/**
 * Numeric categories (millimetres) in the order of their values, "Not recorded" (`none`) last: a
 * scale read by count jumps about.
 */
export function byValue(a: { key: string }, b: { key: string }): number {
  if (a.key === "none" || b.key === "none") return a.key === "none" ? 1 : b.key === "none" ? -1 : 0;
  return Number.parseFloat(a.key) - Number.parseFloat(b.key) || a.key.localeCompare(b.key);
}

const foldedMessage = defineMessage<{ count: number; tasks: string }>({
  id: "stats.agreementFolded",
  defaultMessage:
    "No agreement figure yet for {count, plural, one {# task} other {# tasks}}: {tasks}. A figure needs two readers on one item.",
});

function AgreementSummary({
  tasks,
  taskName,
}: {
  readonly tasks: readonly TaskStats[];
  readonly taskName: (id: string) => string;
}) {
  const intl = useIntl();
  const title = intl.formatMessage(messages.between);
  // Tasks with no figure to show (no measure for their type, or no item two readers share) are
  // one line under the table, not a row each.
  const silent = (stats: TaskStats) => {
    const missing = missingFigure(stats);
    return missing === messages.noMeasure || missing === messages.noShared;
  };
  const rows = tasks.filter((stats) => !silent(stats));
  const folded = tasks.filter(silent);
  return (
    <div className="flex flex-col gap-2">
      {rows.length > 0 && (
        <Table aria-label={title} data-guide="stats-agreement">
          <TableHeader>
            <Column id="task" isRowHeader>
              {intl.formatMessage(messages.task)}
            </Column>
            <Column id="measure">{intl.formatMessage(messages.measure)}</Column>
            <Column id="value" className="text-end">
              {intl.formatMessage(messages.value)}
            </Column>
            <Column id="interval" className="text-end">
              {intl.formatMessage(messages.interval)}
            </Column>
            <Column id="items" className="text-end">
              {intl.formatMessage(messages.items)}
            </Column>
          </TableHeader>
          <TableBody items={rows.map((stats) => ({ id: stats.task, stats }))}>
            {({ stats }) => {
              const missing = missingFigure(stats);
              const figure = stats.group[0];
              // On a handful of items a value is noise: shown muted, and said to be.
              const few = !missing && figure !== undefined && figure.items < MIN_ITEMS;
              return (
                <Row id={stats.task}>
                  <Cell>{taskName(stats.task)}</Cell>
                  <Cell>
                    {missing ? (
                      <span className="text-fg-muted">{intl.formatMessage(missing)}</span>
                    ) : figure ? (
                      <span className="flex flex-wrap items-center gap-x-2">
                        {intl.formatMessage(measureNames[figure.measure])}
                        {few && (
                          <Badge tone="warn" data-guide="stats-too-few">
                            {intl.formatMessage(messages.tooFew)}
                          </Badge>
                        )}
                      </span>
                    ) : (
                      ""
                    )}
                  </Cell>
                  <Cell className={cn("text-end font-mono tabular-nums", few && "text-fg-muted")}>
                    {!missing && figure ? formatFigure(intl, figure) : ""}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {!missing && figure ? intervalOf(intl, figure) : ""}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {!missing && figure ? intl.formatNumber(figure.items) : ""}
                  </Cell>
                </Row>
              );
            }}
          </TableBody>
        </Table>
      )}
      {folded.length > 0 && (
        <p className="text-sm text-fg-muted" data-guide="stats-agreement-folded">
          {intl.formatMessage(foldedMessage, {
            count: folded.length,
            tasks: intl.formatList(
              folded.map((stats) => taskName(stats.task)),
              { type: "conjunction" },
            ),
          })}
        </p>
      )}
    </div>
  );
}

interface TaskCardProps {
  readonly task: Task;
  readonly stats: TaskStats;
  readonly categoryName: (id: string) => string;
  readonly readerName: (key: string) => string;
  readonly maskProgress: { done: number; total: number } | null;
  readonly maskBusy: boolean;
  readonly maskError: string | null;
  readonly onCompareMasks: () => void;
}

function TaskCard({
  task,
  stats,
  categoryName,
  readerName,
  maskProgress,
  maskBusy,
  maskError,
  onCompareMasks,
}: TaskCardProps) {
  const intl = useIntl();
  const name = nameOf(task.name, task.id);
  const categorical = stats.kind !== "interval" && stats.distribution.length > 0;
  const missing = missingFigure(stats);
  const [details, setDetails] = useState(false);
  return (
    <article
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
      aria-labelledby={`stats-task-${task.id}`}
      data-guide="stats-task"
    >
      <header className="flex flex-col gap-1">
        <h3 id={`stats-task-${task.id}`} className="text-base font-semibold">
          {name}
        </h3>
        <p className="text-xs text-fg-muted">{intl.formatMessage(kindNames[stats.kind])}</p>
        <p className="text-sm" data-guide="stats-task-progress">
          {intl.formatMessage(doneMessage, {
            progress:
              stats.targets === null
                ? intl.formatMessage(progressUnknown, { done: stats.completed })
                : intl.formatMessage(progressValue, {
                    done: stats.completed,
                    total: stats.targets,
                  }),
          })}{" "}
          · {intl.formatMessage(summaryMessage, { opinions: stats.opinions, shared: stats.shared })}
        </p>
      </header>
      {stats.kind === "mask" && (
        <div className="flex flex-col gap-2" data-guide="stats-masks">
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.masksNote} />
          </p>
          <Button
            variant="secondary"
            className="self-start"
            isDisabled={maskBusy || (stats.maskCount ?? 0) === 0}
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
      {/* The tables render only while open: a closed disclosure's content is not rendered, and
          transitions there would never finish. */}
      <details
        className="group text-sm"
        data-guide="stats-details"
        open={details}
        onToggle={(event) => setDetails(event.currentTarget.open)}
      >
        <summary className="w-fit cursor-pointer rounded-control text-fg-muted underline underline-offset-2 outline-none focus-visible:focus-ring">
          <FormattedMessage {...messages.details} />
        </summary>
        {details && (
          <div className="mt-3 flex flex-col gap-4">
            {missing ? (
              <p className="text-sm text-fg-muted">
                <FormattedMessage {...missing} />
              </p>
            ) : (
              <>
                <Table aria-label={`${intl.formatMessage(messages.agreement)}: ${name}`}>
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
                    <TableBody
                      items={stats.pairs.map((pair) => ({ id: `${pair.a}|${pair.b}`, pair }))}
                    >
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
              </>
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
            {categorical && (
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
          </div>
        )}
      </details>
    </article>
  );
}
