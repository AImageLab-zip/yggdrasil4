import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { AuditTable } from "./AuditTable.tsx";
import { instanceAuditQuery, nextBefore, projectSlugsQuery } from "./data.ts";
import { AUDIT_PAGE_SIZE, Pager, type PageSize, usePageSize } from "./Pager.tsx";

const messages = defineMessages({
  label: { id: "admin.auditPage.label", defaultMessage: "The instance audit chain" },
  loading: { id: "admin.auditPage.loading", defaultMessage: "Loading events…" },
  pages: { id: "admin.auditPage.pages", defaultMessage: "Pages of events" },
});

/**
 * The instance audit chain, a page at a time (spec §13), for the Status page's Details. The
 * chain pages by cursor: each page starts before the last event of the one above it, so Previous
 * goes back through the cursors already seen.
 */
export function InstanceAudit() {
  const intl = useIntl();
  const [size, setSize] = usePageSize("audit", AUDIT_PAGE_SIZE);
  // The `before` cursor of every page from the newest to the one shown.
  const [cursors, setCursors] = useState<readonly (number | undefined)[]>([undefined]);
  const page = cursors.length - 1;
  const chain = useQuery(instanceAuditQuery(size, cursors[page]));
  const events = chain.data ?? [];
  const next = chain.isPlaceholderData ? undefined : nextBefore(events, size);
  // Objects of instance events are mostly projects: name them by slug while they exist, with
  // one lookup per page of events (not the whole projects table).
  const slugs = useQuery(
    projectSlugsQuery(events.flatMap((event) => (event.objectId ? [event.objectId] : []))),
  );
  const names = slugs.data ?? new Map<string, string>();
  const choose = (value: PageSize) => {
    setSize(value);
    setCursors([undefined]);
  };
  const go = (to: number) => {
    if (to < page) setCursors(cursors.slice(0, to + 1));
    else if (next !== undefined) setCursors([...cursors, next]);
  };
  if (chain.isPending) {
    return (
      <p role="status" className="p-3 text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  if (chain.isError) {
    return (
      <p role="alert" className="p-3 text-sm text-error-fg">
        {errorMessage(intl, chain.error)}
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="min-h-0 flex-1 overflow-auto px-3">
        <AuditTable
          label={intl.formatMessage(messages.label)}
          events={events}
          names={names}
          guide="console-instance-audit"
        />
      </div>
      <div className="shrink-0 border-t border-line px-3 py-2">
        <Pager
          label={intl.formatMessage(messages.pages)}
          page={page}
          hasNext={next !== undefined}
          onPage={go}
          size={size}
          onSize={choose}
          guide="console-audit-pages"
        />
      </div>
    </div>
  );
}
