import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AuditTable, ExportButton } from "./AuditTable.tsx";
import { adminProjectsQuery, instanceAuditQuery } from "./data.ts";

const messages = defineMessages({
  heading: { id: "admin.auditPage.heading", defaultMessage: "Audit log" },
  intro: {
    id: "admin.auditPage.intro",
    defaultMessage:
      "The instance chain, newest first: superadmin actions, project creation and deletion, project requests and user changes. Each project's own chain is on its page. Events are hash-chained and append-only.",
  },
  label: { id: "admin.auditPage.label", defaultMessage: "The instance audit chain" },
  loading: { id: "admin.auditPage.loading", defaultMessage: "Loading events…" },
});

/** The instance audit chain, a page at a time, and its export (spec §13). */
export function AdminAuditPage() {
  usePageGuide(TOURS["console.audit"]);
  const intl = useIntl();
  const chain = useInfiniteQuery(instanceAuditQuery);
  const projects = useQuery(adminProjectsQuery);
  // Objects of instance events are mostly projects: name them by slug while they exist.
  const names = useMemo(
    () => new Map(projects.data?.map((project) => [project.id, project.slug])),
    [projects.data],
  );
  const events = useMemo(() => chain.data?.pages.flat() ?? [], [chain.data]);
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
        <AuditTable
          label={intl.formatMessage(messages.label)}
          events={events}
          names={names}
          hasMore={chain.hasNextPage}
          loadMore={() => void chain.fetchNextPage()}
          loadingMore={chain.isFetchingNextPage}
          guide="console-instance-audit"
        />
      )}
    </section>
  );
}
