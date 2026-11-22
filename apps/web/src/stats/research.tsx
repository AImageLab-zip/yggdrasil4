/**
 * The statistics page's research sections: the annotation effort, from the process log, the
 * human–AI figures, from the annotations (`humanAi.ts`), and the readers against the corrections
 * (`corrections.ts`). Each appears only when its data exists.
 */
import { Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import { StatTile } from "../admin/charts.tsx";
import type { Figure } from "./compute.ts";
import type { CorrectionTask } from "./corrections.ts";
import type { EffortStats, LogData } from "./effort.ts";
import type { HumanAiTask } from "./humanAi.ts";

const messages = defineMessages({
  effort: { id: "stats.effort", defaultMessage: "Annotation effort" },
  effortOwn: { id: "stats.effort.own", defaultMessage: "Your annotation effort" },
  effortOwnNote: {
    id: "stats.effort.ownNote",
    defaultMessage: "Yours only.",
  },
  effortNote: {
    id: "stats.effort.note",
    defaultMessage: "From the process log. Active time: page visible, input in last 60 s.",
  },
  visits: { id: "stats.effort.visits", defaultMessage: "Item visits" },
  activeTime: { id: "stats.effort.activeTime", defaultMessage: "Active time" },
  medianVisit: { id: "stats.effort.medianVisit", defaultMessage: "Median per item visit" },
  sessions: { id: "stats.effort.sessions", defaultMessage: "Sessions" },
  annotator: { id: "stats.effort.annotator", defaultMessage: "Reader" },
  annotators: { id: "stats.effort.annotators", defaultMessage: "Readers" },
  task: { id: "stats.effort.task", defaultMessage: "Task" },
  edits: { id: "stats.effort.edits", defaultMessage: "Edits" },
  strokes: { id: "stats.effort.strokes", defaultMessage: "Mask strokes" },
  voxels: { id: "stats.effort.voxels", defaultMessage: "Voxels painted" },
  undo: { id: "stats.effort.undo", defaultMessage: "Undo" },
  redo: { id: "stats.effort.redo", defaultMessage: "Redo" },
  assists: { id: "stats.effort.assists", defaultMessage: "AI tool uses" },
  byAnnotator: { id: "stats.effort.byAnnotator", defaultMessage: "Effort by reader" },
  byTask: { id: "stats.effort.byTask", defaultMessage: "Effort by task" },
  byArm: { id: "stats.effort.byArm", defaultMessage: "Effort with and without AI help" },
  aiHelp: { id: "stats.aiHelp", defaultMessage: "AI help" },
  offered: { id: "stats.aiHelp.offered", defaultMessage: "Offered" },
  withheld: { id: "stats.aiHelp.withheld", defaultMessage: "Withheld" },
  humanAi: { id: "stats.humanAi", defaultMessage: "Human–AI" },
  humanAiNote: {
    id: "stats.humanAi.note",
    defaultMessage: "Human vs. AI, known answers and repeat readings.",
  },
  adoption: { id: "stats.humanAi.adoption", defaultMessage: "AI proposals taken" },
  readings: { id: "stats.humanAi.readings", defaultMessage: "Readings" },
  unchanged: { id: "stats.humanAi.unchanged", defaultMessage: "Kept unchanged" },
  meanDice: { id: "stats.humanAi.meanDice", defaultMessage: "Mean Dice with the proposal" },
  dismissed: { id: "stats.humanAi.dismissed", defaultMessage: "AI proposals dismissed" },
  dismissals: { id: "stats.humanAi.dismissals", defaultMessage: "Dismissals" },
  processors: {
    id: "stats.humanAi.processors",
    defaultMessage: "Processors against readers",
  },
  value: { id: "stats.humanAi.value", defaultMessage: "Value" },
  items: { id: "stats.humanAi.items", defaultMessage: "Items" },
  between: { id: "stats.humanAi.between", defaultMessage: "Agreement between readers" },
  againstKnown: { id: "stats.humanAi.againstKnown", defaultMessage: "Against known answers" },
  confidence: { id: "stats.humanAi.confidence", defaultMessage: "By self-rated confidence" },
  level: { id: "stats.humanAi.level", defaultMessage: "Confidence" },
  sameConsensus: { id: "stats.humanAi.sameConsensus", defaultMessage: "Same as consensus" },
  sameKnown: { id: "stats.humanAi.sameKnown", defaultMessage: "Same as known answer" },
});

const failedMessage = defineMessage<{ count: number }>({
  id: "stats.effort.failed",
  defaultMessage: "{count, plural, one {# log batch} other {# log batches}} left out (invalid).",
});
const sessionsMessage = defineMessage<{ sessions: number; discarded: number }>({
  id: "stats.effort.sessionsNote",
  defaultMessage:
    "{sessions, plural, one {# session} other {# sessions}}, {discarded, plural, =0 {none deleted} one {# deleted (its work reverted, its log kept)} other {# deleted (their work reverted, their log kept)}}.",
});
const secondMessage = defineMessage<{ visits: number; readers: number; median: string }>({
  id: "stats.effort.second",
  defaultMessage:
    "Second readings of hidden repeat items, left out of the figures above: {visits, plural, one {# item visit} other {# item visits}} by {readers, plural, one {# reader} other {# readers}}, median {median} per visit.",
});
const knownTitle = defineMessage<{ items: number }>({
  id: "stats.humanAi.knownTitle",
  defaultMessage: "Readers against known answers ({items, plural, one {# item} other {# items}})",
});
const repeatTitle = defineMessage<{ items: number }>({
  id: "stats.humanAi.repeatTitle",
  defaultMessage:
    "Readers against themselves, items read twice ({items, plural, one {# item} other {# items}})",
});
const correctionText = defineMessages({
  title: { id: "stats.corrections", defaultMessage: "Readers against corrections" },
  note: {
    id: "stats.corrections.note",
    defaultMessage: "Latest correction vs. the readings it corrects.",
  },
  allReaders: { id: "stats.corrections.allReaders", defaultMessage: "All readers" },
  reader: { id: "stats.corrections.reader", defaultMessage: "Reader" },
});
const correctedItems = defineMessage<{ items: number; readings: number }>({
  id: "stats.corrections.items",
  defaultMessage:
    "{items, plural, one {# corrected item} other {# corrected items}}, {readings, plural, one {# reading} other {# readings}}.",
});
const changedReadings = defineMessage<{ changed: number; measured: number }>({
  id: "stats.corrections.changed",
  defaultMessage:
    "The correction changed {changed} of {measured, plural, one {# reading} other {# readings}}.",
});
const figureValue = defineMessage<{ measure: string; value: string; items: number }>({
  id: "stats.humanAi.figure",
  defaultMessage: "{measure} {value} ({items, plural, one {# item} other {# items}})",
});

/** A duration as the interface writes it: seconds, minutes or hours. */
export function durationText(intl: IntlShape, ms: number | null): string {
  if (ms === null) return "";
  const seconds = ms / 1000;
  if (seconds < 60) {
    return intl.formatNumber(seconds, {
      style: "unit",
      unit: "second",
      unitDisplay: "short",
      maximumFractionDigits: 0,
    });
  }
  if (seconds < 3600) {
    return intl.formatNumber(seconds / 60, {
      style: "unit",
      unit: "minute",
      unitDisplay: "short",
      maximumFractionDigits: 1,
    });
  }
  return intl.formatNumber(seconds / 3600, {
    style: "unit",
    unit: "hour",
    unitDisplay: "short",
    maximumFractionDigits: 1,
  });
}

const number = "text-end font-mono tabular-nums";

interface Names {
  readonly taskName: (id: string) => string;
  readonly readerName: (key: string) => string;
}

/** The annotation effort: active time, visits and edits per annotator, task and AI help arm. */
export function EffortSection({
  stats,
  log,
  taskName,
  readerName,
  own = false,
}: Names & {
  readonly stats: EffortStats;
  readonly log: LogData;
  /** The member's own effort only (they do not export). */
  readonly own?: boolean;
}) {
  const intl = useIntl();
  const n = (value: number) => intl.formatNumber(value);
  const helpName = (offered: boolean) =>
    intl.formatMessage(offered ? messages.offered : messages.withheld);
  return (
    <section className="flex flex-col gap-4" data-guide="stats-effort">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...(own ? messages.effortOwn : messages.effort)} />
      </h2>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.effortNote} />{" "}
        {own && (
          <>
            <FormattedMessage {...messages.effortOwnNote} />{" "}
          </>
        )}
        {intl.formatMessage(sessionsMessage, {
          sessions: stats.sessions,
          discarded: stats.discarded,
        })}
      </p>
      {log.failed > 0 && (
        <p className="text-sm text-warn-fg">
          {intl.formatMessage(failedMessage, { count: log.failed })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label={intl.formatMessage(messages.visits)} value={n(stats.visits)} />
        <StatTile
          label={intl.formatMessage(messages.activeTime)}
          value={durationText(intl, stats.activeMs)}
        />
        <StatTile
          label={intl.formatMessage(messages.medianVisit)}
          value={durationText(intl, stats.median)}
        />
        <StatTile label={intl.formatMessage(messages.sessions)} value={n(stats.sessions)} />
      </div>
      {stats.second.visits > 0 && (
        <p className="text-sm text-fg-muted">
          {intl.formatMessage(secondMessage, {
            visits: stats.second.visits,
            readers: stats.second.readers,
            median: durationText(intl, stats.second.median),
          })}
        </p>
      )}
      {stats.readers.length > 0 && (
        <Table
          aria-label={intl.formatMessage(messages.byAnnotator)}
          data-guide="stats-effort-readers"
        >
          <TableHeader>
            <Column id="reader" isRowHeader>
              {intl.formatMessage(messages.annotator)}
            </Column>
            <Column id="sessions" className="text-end">
              {intl.formatMessage(messages.sessions)}
            </Column>
            <Column id="visits" className="text-end">
              {intl.formatMessage(messages.visits)}
            </Column>
            <Column id="active" className="text-end">
              {intl.formatMessage(messages.activeTime)}
            </Column>
            <Column id="median" className="text-end">
              {intl.formatMessage(messages.medianVisit)}
            </Column>
            <Column id="edits" className="text-end">
              {intl.formatMessage(messages.edits)}
            </Column>
            <Column id="strokes" className="text-end">
              {intl.formatMessage(messages.strokes)}
            </Column>
            <Column id="undo" className="text-end">
              {intl.formatMessage(messages.undo)}
            </Column>
            <Column id="redo" className="text-end">
              {intl.formatMessage(messages.redo)}
            </Column>
            <Column id="assists" className="text-end">
              {intl.formatMessage(messages.assists)}
            </Column>
          </TableHeader>
          <TableBody items={stats.readers.map((r) => ({ id: r.reader, r }))}>
            {({ r }) => (
              <Row id={r.reader}>
                <Cell>{readerName(r.reader)}</Cell>
                <Cell className={number}>{n(r.sessions)}</Cell>
                <Cell className={number}>{n(r.visits)}</Cell>
                <Cell className={number}>{durationText(intl, r.activeMs)}</Cell>
                <Cell className={number}>{durationText(intl, r.median)}</Cell>
                <Cell className={number}>{n(r.edits)}</Cell>
                <Cell className={number}>{n(r.strokes)}</Cell>
                <Cell className={number}>{n(r.undo)}</Cell>
                <Cell className={number}>{n(r.redo)}</Cell>
                <Cell className={number}>{n(r.assists)}</Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      )}
      {stats.tasks.length > 0 && (
        <Table aria-label={intl.formatMessage(messages.byTask)} data-guide="stats-effort-tasks">
          <TableHeader>
            <Column id="task" isRowHeader>
              {intl.formatMessage(messages.task)}
            </Column>
            <Column id="readers" className="text-end">
              {intl.formatMessage(messages.annotators)}
            </Column>
            <Column id="visits" className="text-end">
              {intl.formatMessage(messages.visits)}
            </Column>
            <Column id="median" className="text-end">
              {intl.formatMessage(messages.medianVisit)}
            </Column>
            <Column id="edits" className="text-end">
              {intl.formatMessage(messages.edits)}
            </Column>
            <Column id="strokes" className="text-end">
              {intl.formatMessage(messages.strokes)}
            </Column>
            <Column id="voxels" className="text-end">
              {intl.formatMessage(messages.voxels)}
            </Column>
            <Column id="assists" className="text-end">
              {intl.formatMessage(messages.assists)}
            </Column>
          </TableHeader>
          <TableBody items={stats.tasks.map((t) => ({ id: t.task, t }))}>
            {({ t }) => (
              <Row id={t.task}>
                <Cell>{taskName(t.task)}</Cell>
                <Cell className={number}>{n(t.readers)}</Cell>
                <Cell className={number}>{n(t.visits)}</Cell>
                <Cell className={number}>{durationText(intl, t.median)}</Cell>
                <Cell className={number}>{n(t.edits)}</Cell>
                <Cell className={number}>{n(t.strokes)}</Cell>
                <Cell className={number}>{n(t.added)}</Cell>
                <Cell className={number}>{n(t.assists)}</Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      )}
      {stats.arms.length > 0 && (
        <Table aria-label={intl.formatMessage(messages.byArm)}>
          <TableHeader>
            <Column id="task" isRowHeader>
              {intl.formatMessage(messages.task)}
            </Column>
            <Column id="help">{intl.formatMessage(messages.aiHelp)}</Column>
            <Column id="visits" className="text-end">
              {intl.formatMessage(messages.visits)}
            </Column>
            <Column id="median" className="text-end">
              {intl.formatMessage(messages.medianVisit)}
            </Column>
          </TableHeader>
          <TableBody items={stats.arms.map((a) => ({ id: `${a.task}|${a.offered}`, a }))}>
            {({ id, a }) => (
              <Row id={id}>
                <Cell>{taskName(a.task)}</Cell>
                <Cell>{helpName(a.offered)}</Cell>
                <Cell className={number}>{n(a.visits)}</Cell>
                <Cell className={number}>{durationText(intl, a.median)}</Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

interface HumanAiProps extends Names {
  readonly tasks: readonly HumanAiTask[];
  readonly measureName: (figure: Figure) => string;
  readonly figureText: (figure: Figure) => string;
  /** A confidence level's name: a category of the confidence task rating `task`. */
  readonly levelName: (task: string, level: string) => string;
}

/** Per task, the human–AI figures its data supports. */
export function HumanAiSection({
  tasks,
  taskName,
  readerName,
  measureName,
  figureText,
  levelName,
}: HumanAiProps) {
  const intl = useIntl();
  if (tasks.length === 0) return null;
  const n = (value: number) => intl.formatNumber(value);
  const figure = (found: Figure | undefined) =>
    found && found.items > 0
      ? intl.formatMessage(figureValue, {
          measure: measureName(found),
          value: figureText(found),
          items: found.items,
        })
      : "";
  const share = (found: Figure | undefined) =>
    found && found.items > 0 ? `${figureText(found)} (${intl.formatNumber(found.items)})` : "";
  return (
    <section className="flex flex-col gap-4" data-guide="stats-human-ai">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...messages.humanAi} />
      </h2>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.humanAiNote} />
      </p>
      {tasks.map((t) => {
        const name = taskName(t.task);
        const title = (part: string) => `${part}: ${name}`;
        return (
          <article
            key={t.task}
            aria-labelledby={`stats-human-ai-${t.task}`}
            className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
          >
            <h3 id={`stats-human-ai-${t.task}`} className="text-base font-semibold">
              {name}
            </h3>
            {t.adoption && (
              <Table aria-label={title(intl.formatMessage(messages.adoption))}>
                <TableHeader>
                  <Column id="readings" isRowHeader>
                    {intl.formatMessage(messages.adoption)}
                  </Column>
                  <Column id="unchanged" className="text-end">
                    {intl.formatMessage(messages.unchanged)}
                  </Column>
                  <Column id="dice" className="text-end">
                    {intl.formatMessage(messages.meanDice)}
                  </Column>
                </TableHeader>
                <TableBody items={[{ id: "adoption", a: t.adoption }]}>
                  {({ a }) => (
                    <Row id="adoption">
                      <Cell className={number}>{n(a.readings)}</Cell>
                      <Cell className={number}>
                        {a.measured === 0 ? "" : `${n(a.unchanged)} / ${n(a.measured)}`}
                      </Cell>
                      <Cell className={number}>
                        {a.dice === null
                          ? ""
                          : intl.formatNumber(a.dice, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                      </Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.dismissal && (
              <Table aria-label={title(intl.formatMessage(messages.dismissed))}>
                <TableHeader>
                  <Column id="dismissed" isRowHeader>
                    {intl.formatMessage(messages.dismissed)}
                  </Column>
                  <Column id="dismissals" className="text-end">
                    {intl.formatMessage(messages.dismissals)}
                  </Column>
                </TableHeader>
                <TableBody items={[{ id: "dismissal", d: t.dismissal }]}>
                  {({ d }) => (
                    <Row id="dismissal">
                      <Cell className={number}>{`${n(d.dismissed)} / ${n(d.proposals)}`}</Cell>
                      <Cell className={number}>{n(d.readers)}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.processors.length > 0 && (
              <Table aria-label={title(intl.formatMessage(messages.processors))}>
                <TableHeader>
                  <Column id="processor" isRowHeader>
                    {intl.formatMessage(messages.processors)}
                  </Column>
                  <Column id="value" className="text-end">
                    {intl.formatMessage(messages.value)}
                  </Column>
                </TableHeader>
                <TableBody items={t.processors.map((p) => ({ id: p.reader, p }))}>
                  {({ p }) => (
                    <Row id={p.reader}>
                      <Cell>{readerName(p.reader)}</Cell>
                      <Cell className={number}>{figure(p.figures[0])}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.known.length > 0 && (
              <Table
                aria-label={title(intl.formatMessage(knownTitle, { items: t.knownTargets }))}
                data-guide="stats-known"
              >
                <TableHeader>
                  <Column id="reader" isRowHeader>
                    {intl.formatMessage(knownTitle, { items: t.knownTargets })}
                  </Column>
                  <Column id="value" className="text-end">
                    {intl.formatMessage(messages.value)}
                  </Column>
                </TableHeader>
                <TableBody items={t.known.map((k) => ({ id: k.reader, k }))}>
                  {({ k }) => (
                    <Row id={k.reader}>
                      <Cell>{readerName(k.reader)}</Cell>
                      <Cell className={number}>{figure(k.figures[0])}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.repeat.length > 0 && (
              <Table
                aria-label={title(intl.formatMessage(repeatTitle, { items: t.repeatTargets }))}
                data-guide="stats-repeat"
              >
                <TableHeader>
                  <Column id="reader" isRowHeader>
                    {intl.formatMessage(repeatTitle, { items: t.repeatTargets })}
                  </Column>
                  <Column id="value" className="text-end">
                    {intl.formatMessage(messages.value)}
                  </Column>
                </TableHeader>
                <TableBody items={t.repeat.map((r) => ({ id: r.reader, r }))}>
                  {({ r }) => (
                    <Row id={r.reader}>
                      <Cell>{readerName(r.reader)}</Cell>
                      <Cell className={number}>{figure(r.figures[0])}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.arms.length > 0 && (
              <Table aria-label={title(intl.formatMessage(messages.aiHelp))}>
                <TableHeader>
                  <Column id="help" isRowHeader>
                    {intl.formatMessage(messages.aiHelp)}
                  </Column>
                  <Column id="items" className="text-end">
                    {intl.formatMessage(messages.items)}
                  </Column>
                  <Column id="readings" className="text-end">
                    {intl.formatMessage(messages.readings)}
                  </Column>
                  <Column id="between" className="text-end">
                    {intl.formatMessage(messages.between)}
                  </Column>
                  <Column id="known" className="text-end">
                    {intl.formatMessage(messages.againstKnown)}
                  </Column>
                </TableHeader>
                <TableBody items={t.arms.map((a) => ({ id: String(a.offered), a }))}>
                  {({ id, a }) => (
                    <Row id={id}>
                      <Cell>
                        {intl.formatMessage(a.offered ? messages.offered : messages.withheld)}
                      </Cell>
                      <Cell className={number}>{n(a.targets)}</Cell>
                      <Cell className={number}>{n(a.readings)}</Cell>
                      <Cell className={number}>{figure(a.group[0])}</Cell>
                      <Cell className={number}>{figure(a.known[0])}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
            {t.confidence.length > 0 && (
              <Table aria-label={title(intl.formatMessage(messages.confidence))}>
                <TableHeader>
                  <Column id="level" isRowHeader>
                    {intl.formatMessage(messages.level)}
                  </Column>
                  <Column id="readings" className="text-end">
                    {intl.formatMessage(messages.readings)}
                  </Column>
                  <Column id="consensus" className="text-end">
                    {intl.formatMessage(messages.sameConsensus)}
                  </Column>
                  <Column id="known" className="text-end">
                    {intl.formatMessage(messages.sameKnown)}
                  </Column>
                </TableHeader>
                <TableBody items={t.confidence.map((c) => ({ id: c.level, c }))}>
                  {({ c }) => (
                    <Row id={c.level}>
                      <Cell>{levelName(t.task, c.level)}</Cell>
                      <Cell className={number}>{n(c.readings)}</Cell>
                      <Cell className={number}>{share(c.consensus)}</Cell>
                      <Cell className={number}>{share(c.known)}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
          </article>
        );
      })}
    </section>
  );
}

interface CorrectionsProps extends Names {
  readonly tasks: readonly CorrectionTask[];
  readonly measureName: (figure: Figure) => string;
  readonly figureText: (figure: Figure) => string;
}

/** Per task with corrections, how they changed the readings and each reader's agreement. */
export function CorrectionsSection({
  tasks,
  taskName,
  readerName,
  measureName,
  figureText,
}: CorrectionsProps) {
  const intl = useIntl();
  if (tasks.length === 0) return null;
  const figure = (found: Figure | undefined) =>
    found && found.items > 0
      ? intl.formatMessage(figureValue, {
          measure: measureName(found),
          value: figureText(found),
          items: found.items,
        })
      : "";
  return (
    <section className="flex flex-col gap-4" data-guide="stats-corrections">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...correctionText.title} />
      </h2>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...correctionText.note} />
      </p>
      {tasks.map((t) => {
        const name = taskName(t.task);
        const rows = [
          ...(t.pooled.length > 0
            ? [{ id: "", name: intl.formatMessage(correctionText.allReaders), figures: t.pooled }]
            : []),
          ...t.readers.map((r) => ({
            id: r.reader,
            name: readerName(r.reader),
            figures: r.figures,
          })),
        ];
        return (
          <article
            key={t.task}
            aria-labelledby={`stats-corrections-${t.task}`}
            className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
          >
            <h3 id={`stats-corrections-${t.task}`} className="text-base font-semibold">
              {name}
            </h3>
            <p className="text-sm">
              {intl.formatMessage(correctedItems, { items: t.targets, readings: t.readings })}
              {t.changed !== null && t.measured > 0 && (
                <>
                  {" "}
                  {intl.formatMessage(changedReadings, {
                    changed: t.changed,
                    measured: t.measured,
                  })}
                </>
              )}
            </p>
            {rows.length > 0 && (
              <Table aria-label={`${intl.formatMessage(correctionText.title)}: ${name}`}>
                <TableHeader>
                  <Column id="reader" isRowHeader>
                    {intl.formatMessage(correctionText.reader)}
                  </Column>
                  <Column id="value" className="text-end">
                    {intl.formatMessage(messages.value)}
                  </Column>
                </TableHeader>
                <TableBody items={rows}>
                  {(row) => (
                    <Row id={row.id || "all"}>
                      <Cell>{row.name}</Cell>
                      <Cell className={number}>{figure(row.figures[0])}</Cell>
                    </Row>
                  )}
                </TableBody>
              </Table>
            )}
          </article>
        );
      })}
    </section>
  );
}
