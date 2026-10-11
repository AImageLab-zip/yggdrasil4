/**
 * The statistics page's charts (dataviz rules, as the console's): magnitudes as horizontal bars
 * in one accent with their values at the tips, and "Show as table" for the same values as a
 * table.
 */
import { Button, Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { Table2 } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { BarList } from "../admin/charts.tsx";

const messages = defineMessages({
  showTable: { id: "stats.chart.showTable", defaultMessage: "Show as table" },
  hideTable: { id: "stats.chart.hideTable", defaultMessage: "Hide table" },
  empty: { id: "stats.chart.empty", defaultMessage: "Nothing to count." },
});

export interface ChartRow {
  readonly key: string;
  readonly label: string;
  /** The values of the table's columns; the first is the one the bars draw. */
  readonly values: readonly number[];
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
}: {
  title: string;
  rows: readonly ChartRow[];
  columns: readonly [string, ...string[]];
  guide: string;
}) {
  const intl = useIntl();
  const [table, setTable] = useState(false);
  const [header, ...valueColumns] = columns;
  return (
    <figure className="flex min-w-0 flex-col gap-2" data-guide={guide}>
      <figcaption className="text-sm font-medium">{title}</figcaption>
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
            valueLabel: intl.formatNumber(row.values[0] ?? 0),
          }))}
        />
      )}
      {rows.length > 0 && (
        <Button variant="ghost" className="self-start" onPress={() => setTable((open) => !open)}>
          <Table2 aria-hidden />
          <FormattedMessage {...(table ? messages.hideTable : messages.showTable)} />
        </Button>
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
                  <Cell key={i} className="text-end font-mono tabular-nums">
                    {intl.formatNumber(row.values[i] ?? 0)}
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
