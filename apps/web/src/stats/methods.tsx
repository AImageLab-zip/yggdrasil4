/**
 * A methods paragraph and a dataset card, written from the statistics page's figures by
 * templates: the data (a sealed snapshot's, or the annotations as they stand), the readers and
 * how items were split among them, whether readings were independent, the correction stage and
 * consensus rule, the research options, and each task's agreement with its 95% confidence
 * interval. In the interface's language, for the member to check and adapt. Aggregates only:
 * no pseudonym, answer or annotator's name; nothing is sent anywhere, the card is saved on the
 * member's device (§4.7).
 */
import type { ConsensusRule, Task } from "@yggdrasil/specs";
import { Button } from "@yggdrasil/ui";
import { Copy, Download } from "lucide-react";
import { useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import { saveToDevice } from "../data/save.ts";
import { formatDateTime } from "../i18n/DateTime.tsx";
import { selectKey } from "../i18n/index.ts";
import type { Project } from "../projects/data.ts";
import type { Count, DatasetStats, Figure, Measure, TaskStats } from "./compute.ts";
import { PolishParagraph } from "./polish.tsx";
import { durationText } from "./research.tsx";

/** Where the figures come from. */
export type MethodsSource =
  | { readonly kind: "current"; readonly at: number }
  | {
      readonly kind: "snapshot";
      readonly name: string;
      readonly sealed: string;
      readonly consensus: boolean;
    };

/** A task as the methods describe it. */
export interface MethodsTask {
  readonly task: Task;
  readonly name: string;
  readonly stats: TaskStats;
  /** The rule a consensus follows (the task's, else its type's). */
  readonly rule: ConsensusRule;
  /** Members who gave an opinion. */
  readonly annotators: number;
  /** Processors whose proposals count as readings, by name. */
  readonly processors: readonly string[];
  /** A task on which readers rate their confidence in this one's answers, by name. */
  readonly confidence?: string;
  /**
   * Hidden repeat items: each reader's main figure of their second readings against their first,
   * and the items read twice.
   */
  readonly repeat?: { readonly figures: readonly Figure[]; readonly items: number };
}

export interface MethodsFacts {
  readonly title: string;
  readonly source: MethodsSource;
  /** Whether the page's filters narrow the figures. */
  readonly filtered: boolean;
  readonly dataset: DatasetStats;
  readonly tasks: readonly MethodsTask[];
  readonly siteName: (id: string) => string;
  readonly modalityName: (id: string) => string;
  readonly categoryName: (task: string, id: string) => string;
  readonly measureName: (measure: Measure) => string;
  /** A figure's value as the page shows it ("n/a" when undefined). */
  readonly figureText: (figure: Figure) => string;
  /** The annotation effort from the process log, when the page has it. */
  readonly effort?: {
    readonly visits: number;
    readonly readers: number;
    /** Median active time per item visit, milliseconds. */
    readonly median: number;
    /** Per task worked on (a full log): the dataset card's table. */
    readonly tasks?: readonly {
      readonly name: string;
      readonly visits: number;
      readonly readers: number;
      /** Median active time per item visit, milliseconds. */
      readonly median: number | null;
      readonly edits: number;
      readonly strokes: number;
    }[];
  };
}

const text = defineMessages({
  title: { id: "stats.methods.title", defaultMessage: "Methods and dataset card" },
  note: {
    id: "stats.methods.note",
    defaultMessage: "Generated text: check before use.",
  },
  copy: { id: "stats.methods.copy", defaultMessage: "Copy paragraph" },
  copied: { id: "stats.methods.copied", defaultMessage: "Copied." },
  download: { id: "stats.methods.download", defaultMessage: "Download dataset card" },
  filtered: {
    id: "stats.methods.filtered",
    defaultMessage: "Only the data the statistics page's filters keep is included.",
  },
  independent: {
    id: "stats.methods.independent",
    defaultMessage:
      "Readings were independent: readers saw the others' annotations of an item only after submitting their own.",
  },
  notIndependent: {
    id: "stats.methods.notIndependent",
    defaultMessage: "Readers could see each other's annotations while annotating.",
  },
  correction: {
    id: "stats.methods.correction",
    defaultMessage:
      "A correction stage followed: once every reader of an item had submitted, an annotator who was not among its readers corrected their annotations, and the latest correction is the item's value.",
  },
  known: {
    id: "stats.methods.known",
    defaultMessage:
      "Known answers recorded by administrators served as a reference and are not counted as readings.",
  },
  intervals: {
    id: "stats.methods.intervals",
    defaultMessage:
      "Confidence intervals are 95% percentile bootstrap intervals, resampling items with replacement.",
  },
  software: {
    id: "stats.methods.software",
    defaultMessage:
      "Data were collected, annotated and analysed with Yggdrasil by AImageLab; the statistics were computed in the browser from the decrypted annotations.",
  },
  cardData: { id: "stats.card.data", defaultMessage: "Data" },
  cardProtocol: { id: "stats.card.protocol", defaultMessage: "Annotation protocol" },
  cardAgreement: { id: "stats.card.agreement", defaultMessage: "Agreement between readers" },
  cardMethods: { id: "stats.card.methods", defaultMessage: "Methods" },
  cardTask: { id: "stats.card.task", defaultMessage: "Task" },
  cardMeasure: { id: "stats.card.measure", defaultMessage: "Measure" },
  cardValue: { id: "stats.card.value", defaultMessage: "Value" },
  cardInterval: { id: "stats.card.interval", defaultMessage: "95% CI" },
  cardItems: { id: "stats.card.items", defaultMessage: "Items" },
  cardBySite: { id: "stats.card.bySite", defaultMessage: "Patients by site" },
  cardByModality: { id: "stats.card.byModality", defaultMessage: "Series by modality" },
  cardByScanner: { id: "stats.card.byScanner", defaultMessage: "Series by scanner" },
  cardNoFigure: { id: "stats.card.noFigure", defaultMessage: "Not measured" },
  cardTooFew: { id: "stats.card.tooFew", defaultMessage: "Not estimated (too few items)" },
  cardEffort: { id: "stats.card.effort", defaultMessage: "Annotation effort" },
  cardVisits: { id: "stats.card.visits", defaultMessage: "Item visits" },
  cardAnnotators: { id: "stats.card.annotators", defaultMessage: "Readers" },
  cardMedianVisit: { id: "stats.card.medianVisit", defaultMessage: "Median active time per visit" },
  cardEdits: { id: "stats.card.edits", defaultMessage: "Edits" },
  cardStrokes: { id: "stats.card.strokes", defaultMessage: "Mask strokes" },
});

const sourceCurrent = defineMessage<{ date: string }>({
  id: "stats.methods.sourceCurrent",
  defaultMessage: "Figures were computed on {date} from the annotations as they stood then.",
});
const sourceSnapshot = defineMessage<{ name: string; date: string; consensus: string }>({
  id: "stats.methods.sourceSnapshot",
  defaultMessage:
    "Figures were computed from the dataset snapshot {name}, sealed on {date}{consensus, select, yes {, in which a recorded consensus replaces the readings it combines} other {}}.",
});
const datasetSentence = defineMessage<{
  patients: number;
  studies: number;
  series: number;
  images: number;
  sites: number;
  modalities: string;
}>({
  id: "stats.methods.dataset",
  defaultMessage:
    "The dataset comprises {patients, plural, one {# patient} other {# patients}}, {studies, plural, one {# study} other {# studies}} and {series, plural, one {# series} other {# series}} ({images, plural, one {# image} other {# images}}) from {sites, plural, one {# site} other {# sites}}; modalities: {modalities}.",
});
const taskSentence = defineMessage<{
  task: string;
  level: string;
  design: string;
  readers: number;
  overlap: number;
}>({
  id: "stats.methods.task",
  defaultMessage:
    "{task} was annotated per {level, select, patient {patient} study {study} series {series} asset {image} other {region}}: {design, select, everyone {every reader read every item} balanced {each item was assigned to {readers, plural, one {# reader} other {# readers}}, with loads balanced} overlap {each item was assigned to one reader, and {overlap}% of the items to a second} site {each item was assigned to {readers, plural, one {# reader} other {# readers}} of its site} other {{readers, plural, one {one reader read each item} other {the first # readers to open an item read it}}}}.",
});
const seedSentence = defineMessage<{ seed: number }>({
  id: "stats.methods.seed",
  defaultMessage: "The assignment is seeded (seed {seed}), so it can be reproduced.",
});
const annotatorsSentence = defineMessage<{ annotators: number }>({
  id: "stats.methods.annotators",
  defaultMessage:
    "{annotators, plural, =0 {No reader has answered yet.} one {# reader took part.} other {# readers took part.}}",
});
const consensusSentence = defineMessage<{ rule: string }>({
  id: "stats.methods.consensus",
  defaultMessage:
    "The consensus of several readings is {rule, select, majorityVote {the majority vote} median {the median} mean {the mean} staple {STAPLE, per label} adjudicator {the reading an administrator chose} other {the type's rule}}.",
});
const processorsSentence = defineMessage<{ names: string }>({
  id: "stats.methods.processors",
  defaultMessage: "Proposals of {names} counted as readings.",
});
const assistSentence = defineMessage<{ percent: number; seed: number }>({
  id: "stats.methods.assist",
  defaultMessage:
    "AI help was offered on a random {percent}% of the items (seed {seed}) and withheld on the others.",
});
const assistKeptSentence = defineMessage<{ percent: number; seed: number }>({
  id: "stats.methods.assistKept",
  defaultMessage:
    "Processors' answers were shown on a random {percent}% of the items (seed {seed}) and withheld on the others; the interactive tools were available on every item.",
});
const confidenceSentence = defineMessage<{ name: string }>({
  id: "stats.methods.confidence",
  defaultMessage: "Readers rated their confidence in each answer ({name}).",
});
const repeatSentence = defineMessage<{ percent: number; seed: number; after: number }>({
  id: "stats.methods.repeat",
  defaultMessage:
    "On a random {percent}% of the items (seed {seed}), each reader was shown an item they had read again, without being told, after {after, plural, one {# other item} other {# other items}} or once nothing else was left, as a second, independent reading for their agreement with themselves; second readings count in no other figure.",
});
const selfAgreementSentence = defineMessage<{
  measure: string;
  low: string;
  high: string;
  readers: number;
  items: number;
}>({
  id: "stats.methods.selfAgreement",
  defaultMessage:
    "Agreement of readers with themselves: {readers, plural, one {{measure} {low} (# reader} other {{measure} from {low} to {high} (# readers}}, {items, plural, one {# item read twice} other {# items read twice}}).",
});
const notEstimatedSentence = defineMessage<{ items: number }>({
  id: "stats.methods.notEstimated",
  defaultMessage:
    "Agreement between readers was not estimated ({items, plural, one {# item} other {# items}}).",
});
const agreementSentence = defineMessage<{
  measure: string;
  value: string;
  low: string;
  high: string;
  items: number;
  interval: string;
}>({
  id: "stats.methods.agreement",
  defaultMessage:
    "Agreement between readers: {measure} {value} ({interval, select, yes {95% CI {low} to {high}; } other {}}{items, plural, one {# item} other {# items}}).",
});
const cardTitle = defineMessage<{ title: string }>({
  id: "stats.card.title",
  defaultMessage: "{title}: dataset card",
});
const cardCounts = defineMessage<{
  patients: number;
  studies: number;
  series: number;
  images: number;
}>({
  id: "stats.card.counts",
  defaultMessage:
    "{patients, plural, one {# patient} other {# patients}}, {studies, plural, one {# study} other {# studies}}, {series, plural, one {# series} other {# series}}, {images, plural, one {# image} other {# images}}.",
});
const cardLabels = defineMessage<{ labels: string }>({
  id: "stats.card.labels",
  defaultMessage: "Labels (share of annotated items): {labels}.",
});
const cardFooter = defineMessage<{ date: string }>({
  id: "stats.card.footer",
  defaultMessage: "Generated by Yggdrasil by AImageLab on {date}.",
});

/**
 * Below this many items an agreement figure is not reported as a result: the page shows it muted
 * as "too few items", and the methods text and the dataset card say it was not estimated.
 */
export const MIN_ITEMS = 10;

/** The task's main agreement figure, when it has one with a value on enough items. */
function mainFigure(stats: TaskStats): Figure | undefined {
  const figure = stats.group[0];
  return figure && figure.value !== null && figure.items >= MIN_ITEMS ? figure : undefined;
}

/** The items of a main figure computed on too few of them to report, if it is one. */
function tooFew(stats: TaskStats): number | undefined {
  const figure = stats.group[0];
  return figure && figure.value !== null && figure.items > 0 && figure.items < MIN_ITEMS
    ? figure.items
    : undefined;
}

/** Whether several readers read the task's items (so readings can agree, or be independent). */
function multiReader(task: Task): boolean {
  const design = task.split?.design;
  return design === "everyone" || design === "overlap" || (task.readers ?? 1) > 1;
}

/** The sentences describing one task: its design, readers, independence, options, agreement. */
export function taskSentences(intl: IntlShape, facts: MethodsFacts, entry: MethodsTask): string[] {
  const { task, stats } = entry;
  const out: string[] = [];
  const split = task.split;
  out.push(
    intl.formatMessage(taskSentence, {
      task: entry.name,
      level: task.level,
      design: split?.design ?? "open",
      readers: task.readers ?? 1,
      overlap: split?.overlap ?? 0,
    }),
  );
  if (split) out.push(intl.formatMessage(seedSentence, { seed: split.seed ?? 0 }));
  out.push(intl.formatMessage(annotatorsSentence, { annotators: entry.annotators }));
  if (multiReader(task)) {
    out.push(
      intl.formatMessage(task.independent === false ? text.notIndependent : text.independent),
    );
  }
  if (task.correction) out.push(intl.formatMessage(text.correction));
  if (multiReader(task) || task.correction) {
    out.push(intl.formatMessage(consensusSentence, { rule: selectKey(entry.rule) }));
  }
  if (entry.processors.length > 0) {
    out.push(
      intl.formatMessage(processorsSentence, {
        names: intl.formatList(entry.processors, { type: "conjunction" }),
      }),
    );
  }
  if (task.randomAssist) {
    out.push(
      intl.formatMessage(task.randomAssist.tools === "kept" ? assistKeptSentence : assistSentence, {
        percent: task.randomAssist.percent,
        seed: task.randomAssist.seed ?? 0,
      }),
    );
  }
  if (task.knownAnswers) out.push(intl.formatMessage(text.known));
  if (entry.confidence)
    out.push(intl.formatMessage(confidenceSentence, { name: entry.confidence }));
  if (task.repeat) {
    out.push(
      intl.formatMessage(repeatSentence, {
        percent: task.repeat.percent,
        seed: task.repeat.seed ?? 0,
        after: task.repeat.after ?? 10,
      }),
    );
    const figures = (entry.repeat?.figures ?? []).filter((figure) => figure.value !== null);
    const [first] = figures;
    if (first && entry.repeat) {
      const values = figures.map((figure) => figure.value as number);
      out.push(
        intl.formatMessage(selfAgreementSentence, {
          measure: facts.measureName(first.measure),
          low: facts.figureText({ ...first, value: Math.min(...values) }),
          high: facts.figureText({ ...first, value: Math.max(...values) }),
          readers: figures.length,
          items: entry.repeat.items,
        }),
      );
    }
  }
  const few = tooFew(stats);
  if (few !== undefined) out.push(intl.formatMessage(notEstimatedSentence, { items: few }));
  const figure = mainFigure(stats);
  if (figure) {
    const interval = figure.low !== undefined && figure.high !== undefined;
    out.push(
      intl.formatMessage(agreementSentence, {
        measure: facts.measureName(figure.measure),
        value: facts.figureText(figure),
        low: interval ? facts.figureText({ ...figure, value: figure.low as number }) : "",
        high: interval ? facts.figureText({ ...figure, value: figure.high as number }) : "",
        items: figure.items,
        interval: interval ? "yes" : "no",
      }),
    );
  }
  return out;
}

function sourceSentence(intl: IntlShape, source: MethodsSource): string {
  if (source.kind === "current") {
    return intl.formatMessage(sourceCurrent, {
      date: formatDateTime(intl, source.at, "long"),
    });
  }
  return intl.formatMessage(sourceSnapshot, {
    name: source.name,
    date: formatDateTime(intl, source.sealed, "long"),
    consensus: source.consensus ? "yes" : "no",
  });
}

function datasetText(intl: IntlShape, facts: MethodsFacts): string {
  const { dataset } = facts;
  return intl.formatMessage(datasetSentence, {
    patients: dataset.patients,
    studies: dataset.studies,
    series: dataset.series,
    images: dataset.images,
    sites: dataset.bySite.filter((c) => c.patients > 0).length,
    modalities: intl.formatList(
      dataset.byModality.filter((c) => c.series > 0).map((c) => facts.modalityName(c.key)),
      { type: "conjunction" },
    ),
  });
}

const effortMessage = defineMessage<{ visits: number; readers: number; median: string }>({
  id: "stats.methods.effort",
  defaultMessage:
    "The readers' browsers recorded how they annotated (the process log): {visits, plural, one {# item visit} other {# item visits}} by {readers, plural, one {# reader} other {# readers}}, with a median active time of {median} per visit.",
});

/**
 * The methods text, a paragraph per topic: the data; the tasks; the readers' effort; how
 * intervals and software were used. Topics with nothing to say are left out.
 */
export function methodsParagraphs(intl: IntlShape, facts: MethodsFacts): string[] {
  const data = [sourceSentence(intl, facts.source)];
  if (facts.filtered) data.push(intl.formatMessage(text.filtered));
  data.push(datasetText(intl, facts));
  const tasks = facts.tasks.flatMap((entry) => taskSentences(intl, facts, entry));
  const effort =
    facts.effort && facts.effort.visits > 0
      ? [
          intl.formatMessage(effortMessage, {
            visits: facts.effort.visits,
            readers: facts.effort.readers,
            median: durationText(intl, facts.effort.median),
          }),
        ]
      : [];
  const methods: string[] = [];
  if (facts.tasks.some(({ stats }) => mainFigure(stats)?.low !== undefined)) {
    methods.push(intl.formatMessage(text.intervals));
  }
  methods.push(intl.formatMessage(text.software));
  return [data, tasks, effort, methods]
    .filter((sentences) => sentences.length > 0)
    .map((sentences) => sentences.join(" "));
}

/** The methods text as one string, its paragraphs apart by a blank line (for copying). */
export function methodsParagraph(intl: IntlShape, facts: MethodsFacts): string {
  return methodsParagraphs(intl, facts).join("\n\n");
}

/** Markdown text, with what would break a line or a table cell escaped. */
function md(value: string): string {
  return value.replace(/[\\`*_[\]|<>#]/g, (c) => `\\${c}`).replace(/\s+/g, " ");
}

function countList(counts: readonly Count[], name: (key: string) => string, of: keyof Count) {
  return counts
    .filter((c) => (c[of] as number) > 0)
    .sort((a, b) => (b[of] as number) - (a[of] as number))
    .map((c) => `- ${md(name(c.key))}: ${c[of]}`);
}

/** The dataset card, as Markdown: data, protocol, labels, agreement, methods, attribution. */
export function datasetCard(intl: IntlShape, facts: MethodsFacts, now: number): string {
  const { dataset } = facts;
  const lines: string[] = [`# ${md(intl.formatMessage(cardTitle, { title: facts.title }))}`, ""];
  lines.push(md(sourceSentence(intl, facts.source)));
  if (facts.filtered) lines.push("", md(intl.formatMessage(text.filtered)));
  lines.push("", `## ${intl.formatMessage(text.cardData)}`, "");
  lines.push(
    md(
      intl.formatMessage(cardCounts, {
        patients: dataset.patients,
        studies: dataset.studies,
        series: dataset.series,
        images: dataset.images,
      }),
    ),
  );
  const notRecorded = (key: string) => key;
  for (const [title, counts, name, of] of [
    [text.cardBySite, dataset.bySite, facts.siteName, "patients"],
    [text.cardByModality, dataset.byModality, facts.modalityName, "series"],
    [text.cardByScanner, dataset.byScanner.filter((c) => c.key !== ""), notRecorded, "series"],
  ] as const) {
    const list = countList(counts, name, of);
    if (list.length === 0) continue;
    lines.push("", `### ${intl.formatMessage(title)}`, "", ...list);
  }
  if (facts.tasks.length > 0) {
    lines.push("", `## ${intl.formatMessage(text.cardProtocol)}`);
    for (const entry of facts.tasks) {
      lines.push("", `### ${md(entry.name)}`, "", md(taskSentences(intl, facts, entry).join(" ")));
      const annotated = entry.stats.annotated;
      if (annotated > 0 && entry.stats.prevalence.length > 0) {
        const labels = entry.stats.prevalence.map(
          ({ label, targets }) =>
            `${facts.categoryName(entry.task.id, label)} ${intl.formatNumber(targets / annotated, {
              style: "percent",
              maximumFractionDigits: 0,
            })}`,
        );
        lines.push("", md(intl.formatMessage(cardLabels, { labels: labels.join(", ") })));
      }
    }
    lines.push(
      "",
      `## ${intl.formatMessage(text.cardAgreement)}`,
      "",
      `| ${[text.cardTask, text.cardMeasure, text.cardValue, text.cardInterval, text.cardItems]
        .map((m) => intl.formatMessage(m))
        .join(" | ")} |`,
      "| --- | --- | ---: | ---: | ---: |",
    );
    for (const entry of facts.tasks) {
      const figure = mainFigure(entry.stats);
      const cells = figure
        ? [
            entry.name,
            facts.measureName(figure.measure),
            facts.figureText(figure),
            figure.low !== undefined && figure.high !== undefined
              ? `${facts.figureText({ ...figure, value: figure.low })} – ${facts.figureText({
                  ...figure,
                  value: figure.high,
                })}`
              : "",
            intl.formatNumber(figure.items),
          ]
        : tooFew(entry.stats) !== undefined
          ? [
              entry.name,
              intl.formatMessage(text.cardTooFew),
              "",
              "",
              intl.formatNumber(tooFew(entry.stats) ?? 0),
            ]
          : [entry.name, intl.formatMessage(text.cardNoFigure), "", "", ""];
      lines.push(`| ${cells.map(md).join(" | ")} |`);
    }
  }
  const effortTasks = facts.effort?.tasks ?? [];
  if (facts.effort && effortTasks.length > 0) {
    lines.push(
      "",
      `## ${intl.formatMessage(text.cardEffort)}`,
      "",
      `| ${[
        text.cardTask,
        text.cardVisits,
        text.cardAnnotators,
        text.cardMedianVisit,
        text.cardEdits,
        text.cardStrokes,
      ]
        .map((m) => intl.formatMessage(m))
        .join(" | ")} |`,
      "| --- | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const row of effortTasks) {
      const cells = [
        row.name,
        intl.formatNumber(row.visits),
        intl.formatNumber(row.readers),
        row.median === null ? "" : durationText(intl, row.median),
        intl.formatNumber(row.edits),
        intl.formatNumber(row.strokes),
      ];
      lines.push(`| ${cells.map(md).join(" | ")} |`);
    }
  }
  lines.push(
    "",
    `## ${intl.formatMessage(text.cardMethods)}`,
    "",
    md(methodsParagraph(intl, facts)),
  );
  lines.push(
    "",
    "---",
    "",
    md(intl.formatMessage(cardFooter, { date: formatDateTime(intl, now, "long") })),
    "",
  );
  return lines.join("\n");
}

/** The section: the paragraph, a copy button, and the dataset card saved on the device. */
export function MethodsSection({
  facts,
  fileName,
  project,
}: {
  readonly facts: MethodsFacts;
  readonly fileName: string;
  /** The project, for the assistant's polish (left out: none). */
  readonly project?: Pick<Project, "id" | "manifestVersion" | "membership">;
}) {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const paragraphs = methodsParagraphs(intl, facts);
  const paragraph = paragraphs.join("\n\n");
  const save = () => {
    const bytes = new TextEncoder().encode(datasetCard(intl, facts, Date.now()));
    void saveToDevice(new Uint8Array(bytes), fileName, "text/markdown");
  };
  return (
    <section className="flex flex-col gap-3" data-guide="stats-methods">
      {/* The actions above the text: a long paragraph does not push them below the fold. */}
      <header className="flex max-w-prose flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          <FormattedMessage {...text.title} />
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onPress={() =>
              void navigator.clipboard?.writeText(paragraph).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            <Copy aria-hidden />
            <FormattedMessage {...text.copy} />
          </Button>
          <Button variant="secondary" onPress={save} data-guide="stats-card">
            <Download aria-hidden />
            <FormattedMessage {...text.download} />
          </Button>
          {copied && (
            <span role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...text.copied} />
            </span>
          )}
        </div>
      </header>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...text.note} />
      </p>
      <div
        className="flex max-w-prose flex-col gap-2 rounded-control border border-line bg-surface p-3 text-sm"
        data-guide="stats-methods-text"
      >
        {paragraphs.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </div>
      {project && <PolishParagraph project={project} paragraph={paragraph} />}
    </section>
  );
}
