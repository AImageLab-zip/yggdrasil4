import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Cell,
  Column,
  Meter,
  Row,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { SortDescriptor } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { StatusBadge, statusMessages } from "../projects/ProjectBadges.tsx";
import {
  type AdminProject,
  adminProjectsQuery,
  PROJECT_PAGE,
  type ProjectSort,
  type ProjectStatus,
} from "./data.ts";
import { formatBytes } from "./format.ts";
import { TermsNotice } from "./TermsNotice.tsx";
import { useSettled } from "./UsersPage.tsx";

const messages = defineMessages({
  heading: { id: "admin.projects.heading", defaultMessage: "Projects" },
  loading: { id: "admin.projects.loading", defaultMessage: "Loading projects…" },
  filter: { id: "admin.projects.filter", defaultMessage: "Filter by title or slug" },
  status: { id: "admin.projects.status", defaultMessage: "Status" },
  allStatuses: { id: "admin.projects.allStatuses", defaultMessage: "All statuses" },
  tableLabel: { id: "admin.projects.tableLabel", defaultMessage: "Projects of this instance" },
  project: { id: "admin.projects.project", defaultMessage: "Project" },
  storage: { id: "admin.projects.storage", defaultMessage: "Storage" },
  patients: { id: "admin.projects.patients", defaultMessage: "Patients" },
  studies: { id: "admin.projects.studies", defaultMessage: "Studies" },
  annotations: { id: "admin.projects.annotations", defaultMessage: "Annotations" },
  members: { id: "admin.projects.members", defaultMessage: "Members" },
  lastActivity: { id: "admin.projects.lastActivity", defaultMessage: "Last activity" },
  jobsFailed: { id: "admin.projects.jobsFailed", defaultMessage: "Failed jobs (7 days)" },
  recovery: { id: "admin.projects.recovery", defaultMessage: "Recovery" },
  none: { id: "admin.projects.none", defaultMessage: "No projects match." },
  never: { id: "admin.projects.never", defaultMessage: "Never" },
  notKeyed: { id: "admin.projects.notKeyed", defaultMessage: "Re-share: not keyed yet" },
  pages: { id: "admin.projects.pages", defaultMessage: "Pages of projects" },
  previous: { id: "admin.projects.previous", defaultMessage: "Previous" },
  next: { id: "admin.projects.next", defaultMessage: "Next" },
});

const storageOf = defineMessage<{ used: string; quota: string }>({
  id: "admin.projects.storageOf",
  defaultMessage: "{used} of {quota}",
});

const pendingMembers = defineMessage<{ count: number }>({
  id: "admin.projects.pendingMembers",
  defaultMessage: "+{count, number} pending",
});

const rangeShown = defineMessage<{ first: number; last: number; total: number }>({
  id: "admin.projects.rangeShown",
  defaultMessage:
    "{first, number}–{last, number} of {total, plural, one {# project} other {# projects}}",
});

const pageOf = defineMessage<{ page: number; pages: number }>({
  id: "admin.projects.pageOf",
  defaultMessage: "Page {page, number} of {pages, number}",
});

export const recoveryMessage = defineMessage<{ count: number }>({
  id: "admin.projects.recoveryState",
  defaultMessage:
    "Re-share: {count, plural, =0 {no admin holds the key} one {# admin holds the key} other {# admins hold the key}}",
});

const STATUSES: readonly ProjectStatus[] = [
  "shell",
  "keyed",
  "active",
  "read-only",
  "archived",
  "suspended",
];

const SEARCH_DELAY_MS = 300;

/** Every column sorts on the server, by the key of the same name. */
type SortKey = ProjectSort;

/** Usage bars turn to warning from 80 % of a quota and to error at the quota. */
function StorageCell({ project }: { project: AdminProject }) {
  const intl = useIntl();
  const used = project.usage.storageBytes;
  const quota = project.quotas.storageBytes;
  const text = intl.formatMessage(storageOf, {
    used: formatBytes(intl, used),
    quota: formatBytes(intl, quota),
  });
  return (
    <div className="flex w-36 flex-col gap-1">
      <span className="text-xs whitespace-nowrap">{text}</span>
      <Meter
        aria-label={intl.formatMessage(messages.storage)}
        value={used}
        maxValue={Math.max(quota, 1)}
        valueLabel={text}
      />
    </div>
  );
}

/** Re-share needs an admin who holds the key; fewer than two leaves no spare. */
export function RecoveryCell({ project }: { project: AdminProject }) {
  const count = project.recovery.adminsWithKey;
  if (project.epoch === 0) {
    return (
      <Badge data-guide="recovery-state">
        <FormattedMessage {...messages.notKeyed} />
      </Badge>
    );
  }
  return (
    <Badge tone={count < 2 ? "warn" : "neutral"} data-guide="recovery-state">
      {count < 2 && <TriangleAlert aria-hidden />}
      <FormattedMessage {...recoveryMessage} values={{ count }} />
    </Badge>
  );
}

/**
 * Every project with its usage, sortable and filterable (spec §13). The server filters, sorts
 * and pages (WP-75), so the table stays fast with thousands of projects.
 */
export function AdminProjectsPage() {
  usePageGuide(TOURS["console.projects"], "console");
  const intl = useIntl();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<ProjectStatus | "all">("all");
  const [sort, setSort] = useState<SortDescriptor>({ column: "title", direction: "ascending" });
  const [page, setPage] = useState(0);
  const settled = useSettled(text, SEARCH_DELAY_MS);
  // A new filter or order starts again from the first page.
  const view = {
    text: settled,
    status,
    sort: sort.column as SortKey,
    order: sort.direction === "descending" ? "desc" : "asc",
  } as const;
  const key = JSON.stringify(view);
  const [shownKey, setShownKey] = useState(key);
  if (key !== shownKey) {
    setShownKey(key);
    setPage(0);
  }
  const projects = useQuery(adminProjectsQuery({ ...view, page }));
  const rows = projects.data?.items ?? [];
  const total = projects.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PROJECT_PAGE));
  const number = (value: number) => intl.formatNumber(value);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="admin-projects">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="admin-projects" className="text-lg font-semibold">
          <FormattedMessage {...messages.heading} />
        </h2>
        <div className="ms-auto">
          <TermsNotice />
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          label={intl.formatMessage(messages.filter)}
          value={text}
          onChange={setText}
          type="search"
          className="w-64"
          data-guide="console-project-filter"
        />
        <Select
          label={intl.formatMessage(messages.status)}
          value={status}
          onChange={(key) => setStatus((key ?? "all") as ProjectStatus | "all")}
          className="w-44"
          data-guide="console-status-filter"
        >
          <SelectItem id="all">{intl.formatMessage(messages.allStatuses)}</SelectItem>
          {STATUSES.map((value) => (
            <SelectItem key={value} id={value}>
              {intl.formatMessage(statusMessages[value])}
            </SelectItem>
          ))}
        </Select>
        {projects.data && (
          <p className="ms-auto text-xs text-fg-muted" aria-live="polite">
            <FormattedMessage
              {...rangeShown}
              values={{
                first: total ? page * PROJECT_PAGE + 1 : 0,
                last: page * PROJECT_PAGE + rows.length,
                total,
              }}
            />
          </p>
        )}
      </div>
      {projects.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {projects.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, projects.error)}
        </p>
      )}
      {projects.data && (
        <div className="overflow-x-auto">
          <Table
            aria-label={intl.formatMessage(messages.tableLabel)}
            sortDescriptor={sort}
            onSortChange={setSort}
            data-guide="console-projects"
          >
            <TableHeader>
              <Column id="title" isRowHeader allowsSorting>
                {intl.formatMessage(messages.project)}
              </Column>
              <Column id="status" allowsSorting>
                {intl.formatMessage(messages.status)}
              </Column>
              <Column id="storage" allowsSorting>
                {intl.formatMessage(messages.storage)}
              </Column>
              <Column id="patients" allowsSorting className="text-end">
                {intl.formatMessage(messages.patients)}
              </Column>
              <Column id="studies" allowsSorting className="text-end">
                {intl.formatMessage(messages.studies)}
              </Column>
              <Column id="annotations" allowsSorting className="text-end">
                {intl.formatMessage(messages.annotations)}
              </Column>
              <Column id="members" allowsSorting className="text-end">
                {intl.formatMessage(messages.members)}
              </Column>
              <Column id="lastActivity" allowsSorting>
                {intl.formatMessage(messages.lastActivity)}
              </Column>
              <Column id="jobsFailed" allowsSorting className="text-end">
                {intl.formatMessage(messages.jobsFailed)}
              </Column>
              <Column id="recovery" allowsSorting>
                {intl.formatMessage(messages.recovery)}
              </Column>
            </TableHeader>
            <TableBody items={rows} renderEmptyState={() => intl.formatMessage(messages.none)}>
              {(project) => (
                <Row id={project.id} data-guide="console-project-row">
                  <Cell>
                    <div className="flex min-w-44 flex-col">
                      <Link
                        to="/admin/projects/$projectId"
                        params={{ projectId: project.id }}
                        className="self-start rounded-control font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                      >
                        {project.title}
                      </Link>
                      <span className="font-mono text-xs whitespace-nowrap text-fg-muted">
                        {project.slug}
                      </span>
                    </div>
                  </Cell>
                  <Cell>
                    <StatusBadge status={project.status} />
                  </Cell>
                  <Cell>
                    <StorageCell project={project} />
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {number(project.usage.patients)}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {number(project.usage.studies)}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    {number(project.usage.annotations)}
                  </Cell>
                  <Cell className="text-end font-mono tabular-nums">
                    <div className="flex flex-col items-end">
                      {number(project.usage.members)}
                      {project.usage.pendingMembers > 0 && (
                        <span className="text-xs text-fg-muted">
                          <FormattedMessage
                            {...pendingMembers}
                            values={{ count: project.usage.pendingMembers }}
                          />
                        </span>
                      )}
                    </div>
                  </Cell>
                  <Cell className="whitespace-nowrap">
                    {project.usage.lastActivityAt
                      ? intl.formatDate(project.usage.lastActivityAt, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })
                      : intl.formatMessage(messages.never)}
                  </Cell>
                  <Cell
                    className={`text-end font-mono tabular-nums ${project.usage.jobsFailed7d > 0 ? "text-error-fg" : ""}`}
                  >
                    {number(project.usage.jobsFailed7d)}
                  </Cell>
                  <Cell>
                    <RecoveryCell project={project} />
                  </Cell>
                </Row>
              )}
            </TableBody>
          </Table>
        </div>
      )}
      {pages > 1 && (
        <nav
          aria-label={intl.formatMessage(messages.pages)}
          className="flex items-center justify-end gap-2"
          data-guide="console-projects-pages"
        >
          <Button onPress={() => setPage(page - 1)} isDisabled={page === 0}>
            <ChevronLeft aria-hidden />
            <FormattedMessage {...messages.previous} />
          </Button>
          <span className="text-xs text-fg-muted">
            <FormattedMessage {...pageOf} values={{ page: page + 1, pages }} />
          </span>
          <Button onPress={() => setPage(page + 1)} isDisabled={page + 1 >= pages}>
            <FormattedMessage {...messages.next} />
            <ChevronRight aria-hidden />
          </Button>
        </nav>
      )}
    </section>
  );
}
