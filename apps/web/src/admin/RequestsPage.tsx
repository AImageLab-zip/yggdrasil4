import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Badge,
  type BadgeTone,
  Cell,
  Checkbox,
  Column,
  Row,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { useEffect, useMemo, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import {
  adminRequestsQuery,
  consoleSettingsQuery,
  filterRequests,
  markRequestsSeen,
  type RequestFilter,
  type RequestStatus,
  setRequestDigest,
  setRequestNotices,
} from "./data.ts";

const messages = defineMessages({
  heading: { id: "admin.requests.heading", defaultMessage: "Project requests" },
  intro: {
    id: "admin.requests.intro",
    defaultMessage:
      "Requests from the public form, oldest first. Approving creates the project shell and invites the requester as its first admin.",
  },
  loading: { id: "admin.requests.loading", defaultMessage: "Loading requests…" },
  filter: { id: "admin.requests.filter", defaultMessage: "Filter by title, name or email" },
  show: { id: "admin.requests.show", defaultMessage: "Show" },
  open: { id: "admin.requests.open", defaultMessage: "Open" },
  all: { id: "admin.requests.all", defaultMessage: "All" },
  tableLabel: { id: "admin.requests.tableLabel", defaultMessage: "Project requests" },
  project: { id: "admin.requests.project", defaultMessage: "Project" },
  requester: { id: "admin.requests.requester", defaultMessage: "Requester" },
  support: { id: "admin.requests.support", defaultMessage: "Support" },
  received: { id: "admin.requests.received", defaultMessage: "Received" },
  status: { id: "admin.requests.status", defaultMessage: "Status" },
  none: { id: "admin.requests.none", defaultMessage: "No requests match." },
  notices: {
    id: "admin.requests.notices",
    defaultMessage: "Email me when a new request arrives",
  },
  digest: {
    id: "admin.requests.digest",
    defaultMessage: "One email a day listing them, instead of one per request",
  },
});

const countShown = defineMessage<{ shown: number; total: number }>({
  id: "admin.requests.countShown",
  defaultMessage: "{shown, number} of {total, plural, one {# request} other {# requests}}",
});

export const requestStatusMessages = defineMessages({
  pending: { id: "admin.requests.status.pending", defaultMessage: "Pending" },
  "details-requested": {
    id: "admin.requests.status.detailsRequested",
    defaultMessage: "Details requested",
  },
  approved: { id: "admin.requests.status.approved", defaultMessage: "Approved" },
  declined: { id: "admin.requests.status.declined", defaultMessage: "Declined" },
}) satisfies Record<RequestStatus, MessageDescriptor>;

export const supportMessages = defineMessages({
  hosted: { id: "admin.requests.support.hosted", defaultMessage: "Hosted" },
  "on-prem": { id: "admin.requests.support.onPrem", defaultMessage: "On-prem support" },
});

const statusTones: Record<RequestStatus, BadgeTone> = {
  pending: "info",
  "details-requested": "warn",
  approved: "ok",
  declined: "neutral",
};

export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return (
    <Badge tone={statusTones[status]} data-guide="request-status">
      <FormattedMessage {...requestStatusMessages[status]} />
    </Badge>
  );
}

const STATUSES: readonly RequestStatus[] = ["pending", "details-requested", "approved", "declined"];

/** This superadmin's emails about new requests: applied as soon as it changes. */
function NoticesToggle() {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const settings = useQuery(consoleSettingsQuery);
  const change = useMutation({ mutationFn: (on: boolean) => setRequestNotices(queryClient, on) });
  const digest = useMutation({ mutationFn: (on: boolean) => setRequestDigest(queryClient, on) });
  if (!settings.data) return null;
  return (
    <div className="flex flex-col gap-1">
      <Checkbox
        isSelected={change.isPending ? change.variables : settings.data.requestNotices}
        onChange={(on) => change.mutate(on)}
        isDisabled={change.isPending}
        data-guide="console-request-notices"
      >
        <FormattedMessage {...messages.notices} />
      </Checkbox>
      {settings.data.requestNotices && (
        <Checkbox
          isSelected={digest.isPending ? digest.variables : settings.data.requestDigest}
          onChange={(on) => digest.mutate(on)}
          isDisabled={digest.isPending}
          data-guide="console-request-digest"
        >
          <FormattedMessage {...messages.digest} />
        </Checkbox>
      )}
      {(change.error ?? digest.error) && (
        <p role="alert" className="text-xs text-error-fg">
          {errorMessage(intl, change.error ?? digest.error)}
        </p>
      )}
    </div>
  );
}

/** The requests inbox (spec §13): open requests by default, any status on demand. */
export function AdminRequestsPage() {
  usePageGuide(TOURS["console.requests"]);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const requests = useQuery(adminRequestsQuery);
  // Whatever the inbox has shown is no longer unread for this superadmin.
  const shownAt = requests.dataUpdatedAt;
  useEffect(() => {
    if (shownAt) void markRequestsSeen(queryClient).catch(() => undefined);
  }, [shownAt, queryClient]);
  const [filter, setFilter] = useState<RequestFilter>("open");
  const [text, setText] = useState("");
  const rows = useMemo(
    () => filterRequests(requests.data ?? [], filter, text),
    [requests.data, filter, text],
  );

  return (
    <section className="flex flex-col gap-3" aria-labelledby="admin-requests">
      <div className="flex flex-col gap-1">
        <h2 id="admin-requests" className="text-lg font-semibold">
          <FormattedMessage {...messages.heading} />
        </h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
        <NoticesToggle />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          label={intl.formatMessage(messages.filter)}
          value={text}
          onChange={setText}
          type="search"
          className="w-64"
          data-guide="console-request-filter"
        />
        <Select
          label={intl.formatMessage(messages.show)}
          value={filter}
          onChange={(key) => setFilter((key ?? "open") as RequestFilter)}
          className="w-44"
          data-guide="console-request-status-filter"
        >
          <SelectItem id="open">{intl.formatMessage(messages.open)}</SelectItem>
          {STATUSES.map((status) => (
            <SelectItem key={status} id={status}>
              {intl.formatMessage(requestStatusMessages[status])}
            </SelectItem>
          ))}
          <SelectItem id="all">{intl.formatMessage(messages.all)}</SelectItem>
        </Select>
        {requests.data && (
          <p className="ms-auto text-xs text-fg-muted" aria-live="polite">
            <FormattedMessage
              {...countShown}
              values={{ shown: rows.length, total: requests.data.length }}
            />
          </p>
        )}
      </div>
      {requests.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {requests.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, requests.error)}
        </p>
      )}
      {requests.data && (
        <div className="overflow-x-auto">
          <Table aria-label={intl.formatMessage(messages.tableLabel)} data-guide="console-requests">
            <TableHeader>
              <Column isRowHeader>{intl.formatMessage(messages.project)}</Column>
              <Column>{intl.formatMessage(messages.requester)}</Column>
              <Column>{intl.formatMessage(messages.support)}</Column>
              <Column>{intl.formatMessage(messages.received)}</Column>
              <Column>{intl.formatMessage(messages.status)}</Column>
            </TableHeader>
            <TableBody items={rows} renderEmptyState={() => intl.formatMessage(messages.none)}>
              {(request) => (
                <Row id={request.id} data-guide="console-request-row">
                  <Cell>
                    <div className="flex min-w-44 flex-col">
                      <Link
                        to="/admin/requests/$requestId"
                        params={{ requestId: request.id }}
                        className="self-start rounded-control font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                      >
                        {request.projectTitle}
                      </Link>
                      <span className="text-xs text-fg-muted">{request.institution}</span>
                    </div>
                  </Cell>
                  <Cell>
                    <div className="flex flex-col">
                      <span>{request.requesterName}</span>
                      <span className="font-mono text-xs text-fg-muted">{request.email}</span>
                    </div>
                  </Cell>
                  <Cell className="whitespace-nowrap">
                    {intl.formatMessage(supportMessages[request.support])}
                  </Cell>
                  <Cell className="whitespace-nowrap">
                    {intl.formatDate(request.createdAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Cell>
                  <Cell>
                    <RequestStatusBadge status={request.status} />
                  </Cell>
                </Row>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
