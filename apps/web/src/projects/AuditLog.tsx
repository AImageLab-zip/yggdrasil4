/**
 * A project's audit chain (spec §4, `GET …/audit`): every change to the project, newest pages
 * loaded on demand, each actor named when the reader may list members (admins) and by a short
 * ID otherwise; review reasons are decrypted here. Shown on the Key changes page.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Button, Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { DateTime } from "../i18n/DateTime.tsx";
import { auditQuery } from "./data.ts";
import { membersQuery } from "./members.ts";
import { DecryptedText, Failure, Opened } from "./Opened.tsx";

const messages = defineMessages({
  auditLabel: { id: "project.auditLabel", defaultMessage: "Audit events" },
  auditLoading: { id: "project.auditLoading", defaultMessage: "Loading events…" },
  auditMore: { id: "project.auditMore", defaultMessage: "Load older events" },
  noEvents: { id: "project.noEvents", defaultMessage: "No events." },
  seq: { id: "project.seq", defaultMessage: "#" },
  when: { id: "project.when", defaultMessage: "When" },
  action: { id: "project.action", defaultMessage: "Action" },
  actor: { id: "project.actor", defaultMessage: "Actor" },
  reason: { id: "project.reason", defaultMessage: "Reason" },
  you: { id: "project.you", defaultMessage: "You" },
  system: { id: "project.system", defaultMessage: "System" },
});

export function AuditLog({
  projectId,
  canReadMembers,
}: {
  projectId: string;
  canReadMembers: boolean;
}) {
  const intl = useIntl();
  const chain = useInfiniteQuery(auditQuery(projectId));
  const { data: me } = useQuery(meQuery);
  // Admins see who acted; other members see short IDs (emails are usage metadata).
  const members = useQuery({ ...membersQuery(projectId), enabled: canReadMembers });
  const emails = new Map(members.data?.map((member) => [member.userId, member.email]));
  if (chain.isError) return <Failure error={chain.error} />;
  if (!chain.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.auditLoading} />
      </p>
    );
  }
  const events = chain.data.pages.flat();
  return (
    <div className="flex flex-col gap-3">
      <Table aria-label={intl.formatMessage(messages.auditLabel)} data-guide="audit-table">
        <TableHeader>
          <Column>{intl.formatMessage(messages.seq)}</Column>
          <Column>{intl.formatMessage(messages.when)}</Column>
          <Column isRowHeader>{intl.formatMessage(messages.action)}</Column>
          <Column>{intl.formatMessage(messages.actor)}</Column>
          <Column>{intl.formatMessage(messages.reason)}</Column>
        </TableHeader>
        <TableBody items={events} renderEmptyState={() => intl.formatMessage(messages.noEvents)}>
          {(event) => (
            <Row id={event.id}>
              <Cell className="font-mono text-xs text-fg-muted">{event.seq}</Cell>
              <Cell className="whitespace-nowrap">
                <DateTime value={event.occurredAt} />
              </Cell>
              <Cell className="font-mono text-xs">{event.action}</Cell>
              <Cell>
                {event.actorId === null ? (
                  intl.formatMessage(messages.system)
                ) : event.actorId === me?.id ? (
                  intl.formatMessage(messages.you)
                ) : emails.has(event.actorId) ? (
                  emails.get(event.actorId)
                ) : (
                  <span className="font-mono text-xs" title={event.actorId}>
                    {event.actorId.slice(0, 8)}
                  </span>
                )}
              </Cell>
              <Cell>
                {event.reason && (
                  <Opened
                    projectId={projectId}
                    value={event.reason}
                    type="audit-reason"
                    render={(bytes) => <DecryptedText bytes={bytes} />}
                  />
                )}
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
      {chain.hasNextPage && (
        <Button
          className="self-start"
          onPress={() => void chain.fetchNextPage()}
          isPending={chain.isFetchingNextPage}
          data-guide="audit-more"
        >
          <FormattedMessage {...messages.auditMore} />
        </Button>
      )}
    </div>
  );
}
