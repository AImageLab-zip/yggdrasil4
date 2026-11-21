/**
 * Two snapshots compared: per kind of object and per task, how many each holds, and what
 * the later one added, removed or holds at another revision (or with another status). Both are
 * verified first (their statements over the entries the server lists); a snapshot that does not
 * verify is not compared.
 */
import { useQuery } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import {
  Cell,
  Column,
  cn,
  Row,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableHeader,
} from "@yggdrasil/ui";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { formatDateTime } from "../i18n/DateTime.tsx";
import type { Project } from "../projects/data.ts";
import {
  checkedSnapshotQuery,
  compareSnapshots,
  type EntryKind,
  notesQuery,
  type SnapshotRow,
  snapshotsQuery,
} from "./api.ts";

const messages = defineMessages({
  title: { id: "snapshots.compare.title", defaultMessage: "Compare two snapshots" },
  help: {
    id: "snapshots.compare.help",
    defaultMessage: "Added, removed or changed since.",
  },
  before: { id: "snapshots.compare.before", defaultMessage: "Earlier snapshot" },
  after: { id: "snapshots.compare.after", defaultMessage: "Later snapshot" },
  fewer: {
    id: "snapshots.compare.fewer",
    defaultMessage: "Needs two snapshots.",
  },
  checking: { id: "snapshots.compare.checking", defaultMessage: "Checking both snapshots…" },
  unverified: {
    id: "snapshots.compare.unverified",
    defaultMessage: "Not verified: not compared.",
  },
  kind: { id: "snapshots.compare.kind", defaultMessage: "Objects" },
  task: { id: "snapshots.compare.task", defaultMessage: "Task" },
  earlier: { id: "snapshots.compare.earlierCount", defaultMessage: "Earlier" },
  later: { id: "snapshots.compare.laterCount", defaultMessage: "Later" },
  added: { id: "snapshots.compare.added", defaultMessage: "Added" },
  removed: { id: "snapshots.compare.removed", defaultMessage: "Removed" },
  revised: { id: "snapshots.compare.revised", defaultMessage: "Changed" },
  restatused: { id: "snapshots.compare.restatused", defaultMessage: "Status changed" },
  patient: { id: "snapshots.kind.patient", defaultMessage: "Patients" },
  study: { id: "snapshots.kind.study", defaultMessage: "Studies" },
  series: { id: "snapshots.kind.series", defaultMessage: "Series" },
  asset: { id: "snapshots.kind.asset", defaultMessage: "Files" },
  annotation: { id: "snapshots.kind.annotation", defaultMessage: "Annotations" },
  tasks: { id: "snapshots.compare.tasks", defaultMessage: "Annotations by task" },
});

const optionMessage = defineMessage<{ name: string; when: string }>({
  id: "snapshots.compare.option",
  defaultMessage: "{name} ({when})",
});

function Option({ project, row }: { project: Project; row: SnapshotRow }) {
  const intl = useIntl();
  const notes = useQuery(notesQuery(project.id, row));
  return (
    <>
      {intl.formatMessage(optionMessage, {
        name: notes.data?.name ?? row.id.slice(0, 8),
        when: formatDateTime(intl, row.sealed ?? row.created, "date"),
      })}
    </>
  );
}

function taskName(manifest: Manifest | undefined, task: string): string {
  const name = manifest?.tasks?.find((t) => t.id === task)?.name;
  return typeof name === "string" ? name : task;
}

function Diff({
  project,
  manifest,
  before,
  after,
}: {
  project: Project;
  manifest: Manifest | undefined;
  before: SnapshotRow;
  after: SnapshotRow;
}) {
  const intl = useIntl();
  const first = useQuery(checkedSnapshotQuery(project.id, before));
  const second = useQuery(checkedSnapshotQuery(project.id, after));
  const error = first.error ?? second.error;
  if (error) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, error)}
      </p>
    );
  }
  if (!first.data || !second.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.checking} />
      </p>
    );
  }
  if (
    first.data.verification.status !== "verified" ||
    second.data.verification.status !== "verified"
  ) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        <FormattedMessage {...messages.unverified} />
      </p>
    );
  }
  const comparison = compareSnapshots(first.data.entries, second.data.entries);
  return (
    <>
      <Table aria-label={intl.formatMessage(messages.title)} data-guide="snapshots-diff">
        <TableHeader>
          <Column isRowHeader>{intl.formatMessage(messages.kind)}</Column>
          <Column>{intl.formatMessage(messages.earlier)}</Column>
          <Column>{intl.formatMessage(messages.later)}</Column>
          <Column>{intl.formatMessage(messages.added)}</Column>
          <Column>{intl.formatMessage(messages.removed)}</Column>
          <Column>{intl.formatMessage(messages.revised)}</Column>
          <Column>{intl.formatMessage(messages.restatused)}</Column>
        </TableHeader>
        <TableBody items={comparison.kinds.map((k) => ({ ...k, id: k.kind }))}>
          {(change) => (
            <Row id={change.kind} data-kind={change.kind}>
              <Cell>{intl.formatMessage(messages[change.kind as EntryKind])}</Cell>
              <Cell>{change.before}</Cell>
              <Cell>{change.after}</Cell>
              <Cell>{change.added}</Cell>
              <Cell>{change.removed}</Cell>
              <Cell>{change.kind === "annotation" ? change.revised : ""}</Cell>
              <Cell>{change.kind === "annotation" ? change.restatused : ""}</Cell>
            </Row>
          )}
        </TableBody>
      </Table>
      {comparison.tasks.length > 0 && (
        <Table aria-label={intl.formatMessage(messages.tasks)} data-guide="snapshots-diff-tasks">
          <TableHeader>
            <Column isRowHeader>{intl.formatMessage(messages.task)}</Column>
            <Column>{intl.formatMessage(messages.earlier)}</Column>
            <Column>{intl.formatMessage(messages.later)}</Column>
            <Column>{intl.formatMessage(messages.added)}</Column>
            <Column>{intl.formatMessage(messages.removed)}</Column>
            <Column>{intl.formatMessage(messages.revised)}</Column>
          </TableHeader>
          <TableBody items={comparison.tasks.map((t) => ({ ...t, id: t.task }))}>
            {(change) => (
              <Row id={change.task} data-task={change.task}>
                <Cell>{taskName(manifest, change.task)}</Cell>
                <Cell>{change.before}</Cell>
                <Cell>{change.after}</Cell>
                <Cell>{change.added}</Cell>
                <Cell>{change.removed}</Cell>
                <Cell>{change.revised}</Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      )}
    </>
  );
}

export function CompareSnapshots({
  project,
  manifest,
  className,
}: {
  project: Project;
  manifest: Manifest | undefined;
  className?: string;
}) {
  const intl = useIntl();
  const snapshots = useQuery(snapshotsQuery(project.id));
  const sealed = (snapshots.data ?? []).filter((row) => row.sealed !== null);
  // Newest first: the earlier one defaults to the second newest.
  const [chosen, setChosen] = useState<{ before?: string; after?: string }>({});
  const before = sealed.find((row) => row.id === chosen.before) ?? sealed[1];
  const after = sealed.find((row) => row.id === chosen.after) ?? sealed[0];
  const items = (rows: readonly SnapshotRow[]) =>
    rows.map((row) => (
      <SelectItem key={row.id} id={row.id} textValue={row.id}>
        <Option project={project} row={row} />
      </SelectItem>
    ));
  return (
    <section
      className={cn(
        "flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto rounded-panel border border-line bg-surface p-4 outline-none focus-visible:focus-ring",
        className,
      )}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the panel scrolls, so it scrolls by keyboard too
      tabIndex={0}
      aria-labelledby="snapshots-compare-title"
      data-guide="snapshots-compare"
    >
      <h2 id="snapshots-compare-title" className="text-sm font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      {before === undefined || after === undefined ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.fewer} />
        </p>
      ) : (
        <>
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.help} />
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Select
              label={intl.formatMessage(messages.before)}
              selectedKey={before.id}
              onSelectionChange={(key) =>
                typeof key === "string" && setChosen((c) => ({ ...c, before: key }))
              }
              data-guide="snapshots-compare-before"
            >
              {items(sealed)}
            </Select>
            <Select
              label={intl.formatMessage(messages.after)}
              selectedKey={after.id}
              onSelectionChange={(key) =>
                typeof key === "string" && setChosen((c) => ({ ...c, after: key }))
              }
              data-guide="snapshots-compare-after"
            >
              {items(sealed)}
            </Select>
          </div>
          <Diff project={project} manifest={manifest} before={before} after={after} />
        </>
      )}
    </section>
  );
}
