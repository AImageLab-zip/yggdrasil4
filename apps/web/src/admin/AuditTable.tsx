/**
 * An audit chain in the console: plaintext fields only. Encrypted reasons never reach the page
 * as text; an event that has one says so.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Badge, Button, Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { Download, LockKeyhole } from "lucide-react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { toasts } from "../toasts.ts";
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

function ShortId({ id }: { id: string }) {
  return (
    <span className="font-mono text-xs" title={id}>
      {id.slice(0, 8)}
    </span>
  );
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
                <Cell className="whitespace-nowrap">
                  {intl.formatDate(event.occurredAt, { dateStyle: "medium", timeStyle: "medium" })}
                </Cell>
                <Cell className="font-mono text-xs">{event.action}</Cell>
                <Cell>
                  {event.actorId === null ? (
                    intl.formatMessage(messages.system)
                  ) : (
                    <Actor id={event.actorId} names={names} />
                  )}
                </Cell>
                <Cell>
                  {event.objectId === null ? null : event.action.startsWith("user.") ? (
                    // An account: named by its email, like actors.
                    <Actor id={event.objectId} names={names} />
                  ) : (
                    (names.get(event.objectId) ?? <ShortId id={event.objectId} />)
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
    </div>
  );
}
