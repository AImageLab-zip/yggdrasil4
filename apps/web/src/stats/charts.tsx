/**
 * The statistics page's charts (dataviz rules, as the console's): magnitudes as horizontal bars
 * in one accent with their values at the tips, "Show as table" for the same values as a table,
 * and "Copy as CSV" for the figures.
 */
import { Button, Cell, Column, cn, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { ClipboardCopy, Table2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { BarList } from "../admin/charts.tsx";
import { toasts } from "../toasts.ts";
import { csvField } from "./split.ts";

const messages = defineMessages({
  showTable: { id: "stats.chart.showTable", defaultMessage: "Show as table" },
  hideTable: { id: "stats.chart.hideTable", defaultMessage: "Hide table" },
  empty: { id: "stats.chart.empty", defaultMessage: "Nothing to count." },
  copy: { id: "stats.chart.copy", defaultMessage: "Copy as CSV" },
  copied: { id: "stats.chart.copied", defaultMessage: "Figures copied." },
  copyFailed: { id: "stats.chart.copyFailed", defaultMessage: "The figures could not be copied." },
});

export interface ChartRow {
  readonly key: string;
  readonly label: string;
  /** The values of the table's columns; the first is the one the bars draw. */
  readonly values: readonly number[];
  /** The table's cells as text, when the plain numbers will not do (a share, say). */
  readonly cells?: readonly string[];
  /** The text at the bar's tip; the first value by default. */
  readonly valueLabel?: string;
}

/** The chart's figures as CSV text: the header, then a line per row. */
export function chartCsv(
  columns: readonly string[],
  rows: readonly ChartRow[],
  format: (value: number) => string = String,
): string {
  const lines = [
    columns.map(csvField).join(","),
    ...rows.map((row) =>
      [row.label, ...row.values.map((value, i) => row.cells?.[i] ?? format(value))]
        .map(csvField)
        .join(","),
    ),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Rows as bars of their first value, with a table of every value. `columns` names the row
 * header and each value.
 */
export function BarChart({
  title,
  rows,
  columns,
  guide,
  badge,
  muted = false,
}: {
  title: string;
  rows: readonly ChartRow[];
  columns: readonly [string, ...string[]];
  guide: string;
  /** Beside the title: a caution such as "Too few items". */
  badge?: ReactNode;
  /** The figures are shown but not to be relied on (too few items). */
  muted?: boolean;
}) {
  const intl = useIntl();
  const [table, setTable] = useState(false);
  const [header, ...valueColumns] = columns;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(chartCsv(columns, rows, (value) => String(value)));
      toasts.add({ title: intl.formatMessage(messages.copied), tone: "ok" }, { timeout: 3000 });
    } catch {
      toasts.add({ title: intl.formatMessage(messages.copyFailed), tone: "error" });
    }
  };
  return (
    <figure className="flex min-w-0 flex-col gap-2" data-guide={guide}>
      <figcaption className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {title}
        {badge}
      </figcaption>
      {rows.length === 0 ? (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.empty} />
        </p>
      ) : (
        <BarList
          label={title}
          guide={`${guide}-bars`}
          items={rows.map((row) => ({
            key: row.key,
            label: row.label,
            value: row.values[0] ?? 0,
            valueLabel: row.valueLabel ?? intl.formatNumber(row.values[0] ?? 0),
          }))}
        />
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" onPress={() => setTable((open) => !open)}>
            <Table2 aria-hidden />
            <FormattedMessage {...(table ? messages.hideTable : messages.showTable)} />
          </Button>
          <Button variant="ghost" onPress={() => void copy()} data-guide={`${guide}-copy`}>
            <ClipboardCopy aria-hidden />
            <FormattedMessage {...messages.copy} />
          </Button>
        </div>
      )}
      {table && rows.length > 0 && (
        <Table aria-label={title}>
          <TableHeader>
            <Column id="label" isRowHeader>
              {header}
            </Column>
            {valueColumns.map((name, i) => (
              <Column key={i} id={`v${i}`} className="text-end">
                {name}
              </Column>
            ))}
          </TableHeader>
          <TableBody items={rows}>
            {(row) => (
              <Row id={row.key}>
                <Cell>{row.label}</Cell>
                {valueColumns.map((_, i) => (
                  <Cell
                    key={i}
                    className={cn("text-end font-mono tabular-nums", muted && "text-fg-muted")}
                  >
                    {row.cells?.[i] ?? intl.formatNumber(row.values[i] ?? 0)}
                  </Cell>
                ))}
              </Row>
            )}
          </TableBody>
        </Table>
      )}
    </figure>
  );
}
