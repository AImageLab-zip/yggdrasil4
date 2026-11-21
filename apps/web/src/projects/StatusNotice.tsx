/**
 * What a suspended, read-only or archived project still allows (architecture §7,
 * `authz.STATUS_ALLOWS`), as a line under a project page's header and the workspace's top bar,
 * with when the operator set it and their reason: members otherwise only see controls go missing
 * (or, while suspended, nothing opens). The operator sets these statuses in the console.
 */
import { Lock } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage } from "react-intl";
import type { Project } from "./data.ts";

const messages = defineMessages({
  readOnly: {
    id: "statusNotice.readOnly",
    defaultMessage:
      "Read-only, set by the operator: viewing, statistics and releases work, and admins can still change settings and people; upload, annotation and processors are closed. Work done so far is kept.",
  },
  archived: {
    id: "statusNotice.archived",
    defaultMessage:
      "Archived by the operator: everything can still be viewed and exported; nothing can be changed. Work done so far is kept.",
  },
  suspended: {
    id: "statusNotice.suspended",
    defaultMessage:
      "Suspended by the operator: nothing in it opens until the suspension is lifted. Work done so far is kept.",
  },
});

const since = defineMessage<{ date: Date }>({
  id: "statusNotice.since",
  defaultMessage: "Since {date, date, medium}.",
});

const reason = defineMessage<{ reason: string }>({
  id: "statusNotice.reason",
  defaultMessage: "Reason: {reason}",
});

const NOTICES = {
  "read-only": messages.readOnly,
  archived: messages.archived,
  suspended: messages.suspended,
} as const;

type Shown = Pick<Project, "status"> & Partial<Pick<Project, "statusChange">>;

function shown(status: Project["status"]): status is keyof typeof NOTICES {
  return status in NOTICES;
}

/** The notice's text, inline (phrasing content): what still works, since when, the reason. */
export function StatusText({ project }: { project: Shown }) {
  if (!shown(project.status)) return null;
  const change = project.statusChange;
  return (
    <>
      <FormattedMessage {...NOTICES[project.status]} />
      {change && (
        <>
          {" "}
          <FormattedMessage {...since} values={{ date: new Date(change.since) }} />
        </>
      )}
      {change?.note && (
        <span className="block break-words" data-guide="project-status-reason">
          <FormattedMessage {...reason} values={{ reason: change.note }} />
        </span>
      )}
    </>
  );
}

/** The notice of a suspended, read-only or archived project; nothing for other statuses. */
export function StatusNotice({ project, className }: { project: Shown; className?: string }) {
  if (!shown(project.status)) return null;
  return (
    <p
      role="status"
      className={`flex items-start gap-2 border border-warn/40 bg-warn/10 px-4 py-2 text-sm text-warn-fg ${className ?? "rounded-panel"}`}
      data-guide="project-status-notice"
    >
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">
        <StatusText project={project} />
      </span>
    </p>
  );
}
