import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AuditTable, ExportButton } from "./AuditTable.tsx";
import { instanceAuditQuery, nextBefore, projectSlugsQuery } from "./data.ts";
import { AUDIT_PAGE_SIZE, Pager, type PageSize, usePageSize } from "./Pager.tsx";

const messages = defineMessages({
  heading: { id: "admin.auditPage.heading", defaultMessage: "Audit log" },
  intro: {
    id: "admin.auditPage.intro",
    defaultMessage:
      "The instance chain, newest first: superadmin actions, project creation and deletion, project requests and user changes. Each project's own chain is on its page. Events are hash-chained and append-only.",
  },
  label: { id: "admin.auditPage.label", defaultMessage: "The instance audit chain" },
  loading: { id: "admin.auditPage.loading", defaultMessage: "Loading events…" },
  pages: { id: "admin.auditPage.pages", defaultMessage: "Pages of events" },
});

/**
 * The instance audit chain, a page at a time, and its export (spec §13). The chain pages by
 * cursor: each page starts before the last event of the one above it, so Previous goes back
 * through the cursors already seen.
 */
export function AdminAuditPage() {
  usePageGuide(TOURS["console.audit"]);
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
  return (
    <section className="flex flex-col gap-3" aria-labelledby="admin-audit">
      <h2 id="admin-audit" className="text-lg font-semibold">
        <FormattedMessage {...messages.heading} />
      </h2>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.intro} />
      </p>
      <ExportButton />
      {chain.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {chain.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, chain.error)}
        </p>
      )}
      {chain.data && (
        <>
          <AuditTable
            label={intl.formatMessage(messages.label)}
            events={events}
            names={names}
            guide="console-instance-audit"
          />
          <Pager
            label={intl.formatMessage(messages.pages)}
            page={page}
            hasNext={next !== undefined}
            onPage={go}
            size={size}
            onSize={choose}
            guide="console-audit-pages"
          />
        </>
      )}
    </section>
  );
}
