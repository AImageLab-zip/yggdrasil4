/**
 * An audit chain in the console: plaintext fields only. Encrypted reasons never reach the page
 * as text; an event that has one says so.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge, Button, Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { Download, LockKeyhole } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { DateTime } from "../i18n/DateTime.tsx";
import { toasts } from "../toasts.ts";
import { actionLabel } from "./auditActions.ts";
import { actorQuery, downloadAuditExport } from "./data.ts";

const messages = defineMessages({
  seq: { id: "admin.audit.seq", defaultMessage: "#" },
  when: { id: "admin.audit.when", defaultMessage: "When" },
  action: { id: "admin.audit.action", defaultMessage: "Action" },
  actor: { id: "admin.audit.actor", defaultMessage: "Actor" },
  object: { id: "admin.audit.object", defaultMessage: "Object" },
  reason: { id: "admin.audit.reason", defaultMessage: "Reason" },
  encrypted: { id: "admin.audit.encrypted", defaultMessage: "Encrypted" },
  system: { id: "admin.audit.system", defaultMessage: "System" },
  none: { id: "admin.audit.none", defaultMessage: "No events." },
  more: { id: "admin.audit.more", defaultMessage: "Load more" },
  export: { id: "admin.audit.export", defaultMessage: "Export chain" },
  exportText: {
    id: "admin.audit.exportText",
    defaultMessage: "NDJSON: chain heads, events (no reasons) and verification.",
  },
});

export interface AuditRow {
  readonly id: string;
  readonly seq: number;
  readonly action: string;
  readonly actorId: string | null;
  readonly objectId: string | null;
  readonly occurredAt: string;
  readonly hasReason: boolean;
}

const verifiedMessage = defineMessage<{ events: number }>({
  id: "admin.audit.verified",
  defaultMessage: "Chain verified: {events, plural, one {# event} other {# events}}.",
});

const brokenMessage = defineMessage<{ seq: number }>({
  id: "admin.audit.broken",
  defaultMessage: "The chain does not verify: broken at event {seq, number}.",
});

/**
 * The last 8 hex digits of an ID: a UUIDv7 begins with its timestamp, so its first digits say
 * when, not which.
 */
export function shortId(id: string): string {
  return id.replaceAll("-", "").slice(-8);
}

function ShortId({ id }: { id: string }) {
  return (
    <span className="font-mono text-xs" title={id}>
      {shortId(id)}
    </span>
  );
}

const linkClass =
  "rounded-control underline-offset-2 outline-none hover:underline focus-visible:focus-ring";

/** An event's object: an account by its email, a project or request as a link, else its ID. */
function EventObject({
  action,
  id,
  names,
}: {
  action: string;
  id: string;
  names: ReadonlyMap<string, string>;
}) {
  if (action.startsWith("user.")) return <Actor id={id} names={names} />;
  const named = names.get(id);
  if (named) return named;
  if (action.startsWith("project-request.")) {
    return (
      <Link to="/admin/requests/$requestId" params={{ requestId: id }} className={linkClass}>
        <ShortId id={id} />
      </Link>
    );
  }
  if (action.startsWith("project.")) {
    return (
      <Link to="/admin/projects/$projectId" params={{ projectId: id }} className={linkClass}>
        <ShortId id={id} />
      </Link>
    );
  }
  return <ShortId id={id} />;
}

/** The actor's name when known (members, processors), else the account's email, else its ID. */
function Actor({ id, names }: { id: string; names: ReadonlyMap<string, string> }) {
  const known = names.get(id);
  const email = useQuery({ ...actorQuery(id), enabled: known === undefined });
  if (known) return known;
  if (email.data) return email.data;
  return <ShortId id={id} />;
}

export function AuditTable({
  label,
  events,
  names = new Map(),
  hasMore = false,
  loadMore,
  loadingMore = false,
  guide,
}: {
  label: string;
  events: readonly AuditRow[];
  names?: ReadonlyMap<string, string>;
  /** A "Load more" button under the table (a project's chain); pages have their own pager. */
  hasMore?: boolean;
  loadMore?: () => void;
  loadingMore?: boolean;
  guide: string;
}) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <Table aria-label={label} data-guide={guide}>
          <TableHeader className="sticky top-0 z-10 bg-surface">
            <Column>{intl.formatMessage(messages.seq)}</Column>
            <Column>{intl.formatMessage(messages.when)}</Column>
            <Column isRowHeader>{intl.formatMessage(messages.action)}</Column>
            <Column>{intl.formatMessage(messages.actor)}</Column>
            <Column>{intl.formatMessage(messages.object)}</Column>
            <Column>{intl.formatMessage(messages.reason)}</Column>
          </TableHeader>
          <TableBody items={events} renderEmptyState={() => intl.formatMessage(messages.none)}>
            {(event) => (
              <Row id={event.id} data-guide="console-audit-row">
                <Cell className="font-mono text-xs text-fg-muted tabular-nums">{event.seq}</Cell>
                <Cell>
                  <DateTime value={event.occurredAt} />
                </Cell>
                <Cell>
                  {actionLabel(intl, event.action) ?? (
                    <span className="font-mono text-xs">{event.action}</span>
                  )}
                </Cell>
                <Cell>
                  {event.actorId === null ? (
                    intl.formatMessage(messages.system)
                  ) : (
                    <Actor id={event.actorId} names={names} />
                  )}
                </Cell>
                <Cell>
                  {event.objectId !== null && (
                    <EventObject action={event.action} id={event.objectId} names={names} />
                  )}
                </Cell>
                <Cell>
                  {event.hasReason && (
                    <Badge>
                      <LockKeyhole aria-hidden />
                      <FormattedMessage {...messages.encrypted} />
                    </Badge>
                  )}
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
      {hasMore && loadMore && (
        <Button className="self-start" onPress={loadMore} isPending={loadingMore}>
          <FormattedMessage {...messages.more} />
        </Button>
      )}
    </div>
  );
}

/** Downloads a chain's export: the instance chain without `projectId`. */
export function ExportButton({
  projectId,
  compact = false,
}: {
  projectId?: string;
  /** Leaves the format's explanation to the button's tooltip-free context (a panel's header). */
  compact?: boolean;
}) {
  const intl = useIntl();
  const download = useMutation({
    mutationFn: () => downloadAuditExport(projectId),
    onError: (error) => toasts.add({ title: errorMessage(intl, error), tone: "error" }),
  });
  const result = download.data;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        onPress={() => download.mutate()}
        isPending={download.isPending}
        data-guide="console-audit-export"
      >
        <Download aria-hidden />
        <FormattedMessage {...messages.export} />
      </Button>
      {!compact && (
        <span className="text-xs text-fg-muted">
          <FormattedMessage {...messages.exportText} />
        </span>
      )}
      {result && (
        <span
          role="status"
          className={`text-xs ${result.verified ? "text-ok-fg" : "font-medium text-error-fg"}`}
          data-guide="console-audit-verified"
        >
          {result.verified
            ? intl.formatMessage(verifiedMessage, { events: result.events })
            : intl.formatMessage(brokenMessage, { seq: result.brokenAt ?? 0 })}
        </span>
      )}
    </div>
  );
}
