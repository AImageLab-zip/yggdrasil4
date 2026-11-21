/**
 * The statistics page's sections for deep learning and for hard examples: label prevalence and
 * extent per label, annotated items per site, a leakage-safe split of the patients, and the items
 * readers disagree on most with their soft labels. Each appears only when its data exists.
 */
import { Link } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Cell,
  Column,
  NumberField,
  Row,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import { saveToDevice } from "../data/save.ts";
import { BarChart } from "./charts.tsx";
import type { DatasetRows, HardExample, TaskStats } from "./compute.ts";
import { MIN_ITEMS } from "./methods.tsx";
import { csvField, SPLITS, type Split, splitPatients } from "./split.ts";

const messages = defineMessages({
  labels: { id: "stats.labels", defaultMessage: "Labels" },
  noLabel: { id: "stats.noLabel", defaultMessage: "Whole annotation" },
  itemsWith: { id: "stats.itemsWith", defaultMessage: "Items" },
  label: { id: "stats.label", defaultMessage: "Label" },
  share: { id: "stats.share", defaultMessage: "Share of annotated items" },
  annotations: { id: "stats.extent.annotations", defaultMessage: "Annotations" },
  median: { id: "stats.extent.median", defaultMessage: "Median" },
  range: { id: "stats.range", defaultMessage: "Range" },
  unit: { id: "stats.unit", defaultMessage: "Unit" },
  coverage: { id: "stats.coverage", defaultMessage: "Annotated items by site" },
  site: { id: "stats.coverage.site", defaultMessage: "Site" },
  task: { id: "stats.coverage.task", defaultMessage: "Task" },
  annotated: { id: "stats.annotated", defaultMessage: "Annotated" },
  missing: { id: "stats.missing", defaultMessage: "Missing" },
  split: { id: "stats.split", defaultMessage: "Split for training" },
  splitNote: {
    id: "stats.splitNote",
    defaultMessage: "Patients stay in one split; sites split evenly. Same seed, same split.",
  },
  train: { id: "stats.split.train", defaultMessage: "Training" },
  validation: { id: "stats.split.validation", defaultMessage: "Validation" },
  test: { id: "stats.split.test", defaultMessage: "Test" },
  seed: { id: "stats.split.seed", defaultMessage: "Seed" },
  splitColumn: { id: "stats.split.column", defaultMessage: "Split" },
  patients: { id: "stats.split.patients", defaultMessage: "Patients" },
  studies: { id: "stats.split.studies", defaultMessage: "Studies" },
  series: { id: "stats.split.series", defaultMessage: "Series" },
  images: { id: "stats.split.images", defaultMessage: "Images" },
  saveSplit: { id: "stats.split.save", defaultMessage: "Download as CSV" },
  hard: { id: "stats.hard", defaultMessage: "Hard examples" },
  hardNote: {
    id: "stats.hardNote",
    defaultMessage: "Items with 2+ readers, most disagreement first.",
  },
  readers: { id: "stats.hard.readers", defaultMessage: "Readers" },
  disagreement: { id: "stats.disagreement", defaultMessage: "Disagreement" },
  soft: { id: "stats.soft", defaultMessage: "Soft labels" },
  frames: { id: "stats.unit.frames", defaultMessage: "frames" },
});

const fewItems = defineMessage<{ count: number }>({
  id: "stats.fewItems",
  defaultMessage: "Too few items (n = {count, number})",
});

const prevalenceTitle = defineMessage<{ task: string }>({
  id: "stats.prevalenceTitle",
  defaultMessage: "Label prevalence: {task}",
});
const extentTitle = defineMessage<{ task: string }>({
  id: "stats.extentTitle",
  defaultMessage: "Extent per label: {task}",
});
const hardTitle = defineMessage<{ task: string }>({
  id: "stats.hardTitle",
  defaultMessage: "Hard examples: {task}",
});
const atFrame = defineMessage<{ item: string; frame: number }>({
  id: "stats.hard.atFrame",
  defaultMessage: "{item}, frame {frame, number}",
});
const rangeValue = defineMessage<{ min: string; max: string }>({
  id: "stats.rangeValue",
  defaultMessage: "{min} to {max}",
});
const softValue = defineMessage<{ category: string; share: number }>({
  id: "stats.softValue",
  defaultMessage: "{category} {share, number, percent}",
});
const shareLabel = defineMessage<{ split: string }>({
  id: "stats.split.share",
  defaultMessage: "{split} (%)",
});

/** A unit as shown: symbols as they are written, words through the catalog. */
export function unitText(intl: IntlShape, unit: string | undefined): string {
  switch (unit) {
    case undefined:
    case "1":
      return "";
    case "mm2":
      return "mm²";
    case "mm3":
      return "mm³";
    case "px2":
      return "px²";
    case "px3":
      return "px³";
    case "frames":
      return intl.formatMessage(messages.frames);
    default:
      return unit;
  }
}

/** A measured value: up to three significant fractional digits. */
export function formatValue(intl: IntlShape, value: number): string {
  return intl.formatNumber(value, { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

/** Where an item is and how it is named: a link to it in the workspace where it has one. */
export interface ItemRef {
  readonly name: string;
  readonly search?: { readonly item: string; readonly asset?: string; readonly frame?: number };
}

interface TaskTablesProps {
  readonly tasks: readonly TaskStats[];
  readonly taskName: (id: string) => string;
  readonly categoryName: (task: string, id: string) => string;
}

/** Shares on fewer annotated items than this are shown muted and marked, as agreement is. */
const FEW_ITEMS = MIN_ITEMS;

/**
 * Per task, a card: how often each label was given, as bars (a table on demand), and how large
 * its annotations are. Cards sit two or three to a row. Shares on fewer than `MIN_ITEMS`
 * annotated items are muted and marked "Too few items".
 */
export function LabelTables({ tasks, taskName, categoryName }: TaskTablesProps) {
  const intl = useIntl();
  const shown = tasks.filter((t) => t.prevalence.length > 0 || t.extents.length > 0);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-4" data-guide="stats-labels">
      <h3 className="text-base font-semibold">
        <FormattedMessage {...messages.labels} />
      </h3>
      <div className="grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {shown.map((t) => {
          const name = taskName(t.task);
          const label = (id: string) =>
            id === "" ? intl.formatMessage(messages.noLabel) : categoryName(t.task, id);
          const few = t.annotated > 0 && t.annotated < FEW_ITEMS;
          const share = (targets: number) =>
            intl.formatNumber(t.annotated === 0 ? 0 : targets / t.annotated, {
              style: "percent",
              maximumFractionDigits: 0,
            });
          return (
            <section
              key={t.task}
              className="flex min-w-0 flex-col gap-4 rounded-panel border border-line bg-surface p-4"
              aria-label={name}
            >
              {t.prevalence.length > 0 && (
                <BarChart
                  title={intl.formatMessage(prevalenceTitle, { task: name })}
                  guide="stats-prevalence"
                  muted={few}
                  badge={
                    few && (
                      <Badge tone="warn" data-guide="stats-prevalence-few">
                        {intl.formatMessage(fewItems, { count: t.annotated })}
                      </Badge>
                    )
                  }
                  columns={[
                    intl.formatMessage(messages.label),
                    intl.formatMessage(messages.itemsWith),
                    intl.formatMessage(messages.share),
                  ]}
                  rows={t.prevalence.map((p) => ({
                    key: p.label,
                    label: label(p.label),
                    values: [p.targets, t.annotated === 0 ? 0 : p.targets / t.annotated],
                    cells: [intl.formatNumber(p.targets), share(p.targets)],
                    // On a handful of items a share is noise: the count alone at the bar.
                    valueLabel: few
                      ? intl.formatNumber(p.targets)
                      : `${intl.formatNumber(p.targets)} · ${share(p.targets)}`,
                  }))}
                />
              )}
              {t.extents.length > 0 && (
                <Table
                  aria-label={intl.formatMessage(extentTitle, { task: name })}
                  data-guide="stats-extents"
                >
                  <TableHeader>
                    <Column id="label" isRowHeader>
                      {intl.formatMessage(extentTitle, { task: name })}
                    </Column>
                    <Column id="n" className="text-end">
                      {intl.formatMessage(messages.annotations)}
                    </Column>
                    <Column id="median" className="text-end">
                      {intl.formatMessage(messages.median)}
                    </Column>
                    <Column id="range" className="text-end">
                      {intl.formatMessage(messages.range)}
                    </Column>
                    <Column id="unit">{intl.formatMessage(messages.unit)}</Column>
                  </TableHeader>
                  <TableBody items={t.extents.map((e) => ({ id: `${e.label}|${e.unit}`, e }))}>
                    {({ e }) => (
                      <Row id={`${e.label}|${e.unit}`}>
                        <Cell>{label(e.label)}</Cell>
                        <Cell className="text-end font-mono tabular-nums">
                          {intl.formatNumber(e.n)}
                        </Cell>
                        <Cell className="text-end font-mono tabular-nums">
                          {formatValue(intl, e.median)}
                        </Cell>
                        <Cell className="text-end font-mono tabular-nums">
                          {intl.formatMessage(rangeValue, {
                            min: formatValue(intl, e.min),
                            max: formatValue(intl, e.max),
                          })}
                        </Cell>
                        <Cell>{unitText(intl, e.unit)}</Cell>
                      </Row>
                    )}
                  </TableBody>
                </Table>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Per site and task, the items and how many are annotated (what is missing). */
export function CoverageTable({
  tasks,
  taskName,
  siteName,
}: {
  readonly tasks: readonly TaskStats[];
  readonly taskName: (id: string) => string;
  readonly siteName: (id: string) => string;
}) {
  const intl = useIntl();
  const rows = tasks.flatMap((t) =>
    t.coverage.map((c) => ({ id: `${c.site}|${t.task}`, task: t.task, ...c })),
  );
  if (rows.length === 0) return null;
  const title = intl.formatMessage(messages.coverage);
  return (
    <div className="flex flex-col gap-2" data-guide="stats-coverage">
      <h3 className="text-base font-semibold">{title}</h3>
      <Table aria-label={title}>
        <TableHeader>
          <Column id="site" isRowHeader>
            {intl.formatMessage(messages.site)}
          </Column>
          <Column id="task">{intl.formatMessage(messages.task)}</Column>
          <Column id="annotated" className="text-end">
            {intl.formatMessage(messages.annotated)}
          </Column>
          <Column id="missing" className="text-end">
            {intl.formatMessage(messages.missing)}
          </Column>
        </TableHeader>
        <TableBody items={rows}>
          {(row) => (
            <Row id={row.id}>
              <Cell>{siteName(row.site)}</Cell>
              <Cell>{taskName(row.task)}</Cell>
              <Cell className="text-end font-mono tabular-nums">
                {`${intl.formatNumber(row.annotated)} / ${intl.formatNumber(row.targets)}`}
              </Cell>
              <Cell className="text-end font-mono tabular-nums">
                {intl.formatNumber(
                  row.targets === 0 ? 0 : Math.max(0, row.targets - row.annotated) / row.targets,
                  { style: "percent", maximumFractionDigits: 0 },
                )}
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/** A seeded, patient-grouped, site-stratified split of the filtered dataset. */
export function SplitHelper({
  rows,
  pseudonymOf,
  siteName,
  fileName,
}: {
  readonly rows: DatasetRows;
  readonly pseudonymOf: (patient: string) => string;
  readonly siteName: (id: string) => string;
  readonly fileName: string;
}) {
  const intl = useIntl();
  const [shares, setShares] = useState<[number, number, number]>([70, 15, 15]);
  const [seed, setSeed] = useState("1");
  const split = useMemo(() => splitPatients(rows.patients, shares, seed), [rows, shares, seed]);
  const counts = useMemo(() => {
    const out = new Map<
      Split,
      { patients: number; studies: number; series: number; images: number }
    >(SPLITS.map((s) => [s, { patients: 0, studies: 0, series: 0, images: 0 }]));
    for (const p of rows.patients) {
      const entry = out.get(split.get(p.id) ?? "train");
      if (entry) entry.patients += 1;
    }
    for (const s of rows.studies) {
      const entry = out.get(split.get(s.patient) ?? "train");
      if (entry) entry.studies += 1;
    }
    for (const s of rows.series) {
      const entry = out.get(split.get(s.patient) ?? "train");
      if (entry) {
        entry.series += 1;
        entry.images += s.images;
      }
    }
    return out;
  }, [rows, split]);
  if (rows.patients.length === 0) return null;
  const names: Record<Split, string> = {
    train: intl.formatMessage(messages.train),
    validation: intl.formatMessage(messages.validation),
    test: intl.formatMessage(messages.test),
  };
  const title = intl.formatMessage(messages.split);
  const save = () => {
    const lines = [
      ["patient", "pseudonym", "site", "split"].join(","),
      ...rows.patients.map((p) =>
        [p.id, pseudonymOf(p.id), siteName(p.site), split.get(p.id) ?? "train"]
          .map(csvField)
          .join(","),
      ),
    ];
    const bytes = new TextEncoder().encode(`${lines.join("\r\n")}\r\n`);
    void saveToDevice(new Uint8Array(bytes), fileName, "text/csv");
  };
  return (
    <div className="flex flex-col gap-3" data-guide="stats-split">
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.splitNote} />
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {SPLITS.map((s, i) => (
          <NumberField
            key={s}
            label={intl.formatMessage(shareLabel, { split: names[s] })}
            value={shares[i]}
            minValue={0}
            maxValue={100}
            onChange={(value) =>
              setShares((previous) => {
                const next = [...previous] as [number, number, number];
                next[i] = Number.isFinite(value) ? value : 0;
                return next;
              })
            }
            className="w-36"
          />
        ))}
        <TextField
          label={intl.formatMessage(messages.seed)}
          value={seed}
          onChange={setSeed}
          className="w-36"
        />
        <Button variant="secondary" onPress={save}>
          <Download aria-hidden />
          <FormattedMessage {...messages.saveSplit} />
        </Button>
      </div>
      <Table aria-label={title}>
        <TableHeader>
          <Column id="split" isRowHeader>
            {intl.formatMessage(messages.splitColumn)}
          </Column>
          <Column id="patients" className="text-end">
            {intl.formatMessage(messages.patients)}
          </Column>
          <Column id="studies" className="text-end">
            {intl.formatMessage(messages.studies)}
          </Column>
          <Column id="series" className="text-end">
            {intl.formatMessage(messages.series)}
          </Column>
          <Column id="images" className="text-end">
            {intl.formatMessage(messages.images)}
          </Column>
        </TableHeader>
        <TableBody items={SPLITS.map((s) => ({ id: s, c: counts.get(s) }))}>
          {({ id, c }) => (
            <Row id={id}>
              <Cell>{names[id]}</Cell>
              {(["patients", "studies", "series", "images"] as const).map((key) => (
                <Cell key={key} className="text-end font-mono tabular-nums">
                  {intl.formatNumber(c?.[key] ?? 0)}
                </Cell>
              ))}
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/** A hard example's disagreement, as its basis measures it. */
function disagreementText(intl: IntlShape, example: HardExample): string {
  const value = formatValue(intl, example.score);
  const unit = unitText(intl, example.unit);
  return unit === "" ? value : `${value} ${unit}`;
}

/** Per task, the items its readers disagree on most, linked to the workspace. */
export function HardExamples({
  projectId,
  tasks,
  taskName,
  categoryName,
  itemOf,
}: TaskTablesProps & {
  readonly projectId: string;
  readonly itemOf: (target: string) => ItemRef;
}) {
  const intl = useIntl();
  const shown = tasks.filter((t) => t.hard.length > 0);
  if (shown.length === 0) return null;
  return (
    <section className="flex flex-col gap-4" data-guide="stats-hard">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...messages.hard} />
      </h2>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.hardNote} />
      </p>
      {shown.map((t) => {
        const title = intl.formatMessage(hardTitle, { task: taskName(t.task) });
        const soft = t.hard.some((h) => h.soft !== undefined);
        return (
          <Table key={t.task} aria-label={title}>
            <TableHeader>
              <Column id="item" isRowHeader>
                {title}
              </Column>
              <Column id="readers" className="text-end">
                {intl.formatMessage(messages.readers)}
              </Column>
              <Column id="score" className="text-end">
                {intl.formatMessage(messages.disagreement)}
              </Column>
              {soft ? <Column id="soft">{intl.formatMessage(messages.soft)}</Column> : null}
            </TableHeader>
            <TableBody items={t.hard.map((h) => ({ id: `${h.target}#${h.frame ?? ""}`, h }))}>
              {({ id, h }) => {
                const found = itemOf(h.target);
                // A video's masks are compared frame by frame (frames shown from 1), each linked
                // to its frame.
                const item =
                  h.frame === undefined
                    ? found
                    : {
                        name: intl.formatMessage(atFrame, { item: found.name, frame: h.frame + 1 }),
                        // The address counts frames from 1, as the player does.
                        ...(found.search && { search: { ...found.search, frame: h.frame + 1 } }),
                      };
                return (
                  <Row id={id}>
                    <Cell>
                      {item.search ? (
                        <Link
                          to="/projects/$projectId/workspace"
                          params={{ projectId }}
                          search={item.search}
                          className="rounded-control underline outline-none focus-visible:focus-ring"
                        >
                          {item.name}
                        </Link>
                      ) : (
                        item.name
                      )}
                    </Cell>
                    <Cell className="text-end font-mono tabular-nums">
                      {intl.formatNumber(h.readers)}
                    </Cell>
                    <Cell className="text-end font-mono tabular-nums">
                      {disagreementText(intl, h)}
                    </Cell>
                    {soft ? (
                      <Cell>
                        {(h.soft ?? [])
                          .map(({ category, share }) =>
                            intl.formatMessage(softValue, {
                              category: categoryName(t.task, category),
                              share,
                            }),
                          )
                          .join(", ")}
                      </Cell>
                    ) : null}
                  </Row>
                );
              }}
            </TableBody>
          </Table>
        );
      })}
    </section>
  );
}
