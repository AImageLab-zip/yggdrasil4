/**
 * What a read-only or archived project still allows (architecture §7, `authz.STATUS_ALLOWS`), as
 * a line under a project page's header and the workspace's top bar: members otherwise only see
 * controls go missing. The operator sets these statuses in the console.
 */
import { Lock } from "lucide-react";
import { defineMessages, FormattedMessage } from "react-intl";
import type { Project } from "./data.ts";

const messages = defineMessages({
  readOnly: {
    id: "statusNotice.readOnly",
    defaultMessage:
      "Read-only, set by the operator: viewing, statistics and releases work, and admins can still change settings and members; upload, annotation and processors are closed. Work done so far is kept.",
  },
  archived: {
    id: "statusNotice.archived",
    defaultMessage:
      "Archived by the operator: everything can still be viewed and exported; nothing can be changed. Work done so far is kept.",
  },
});

/** The notice of a read-only or archived project; nothing for other statuses. */
export function StatusNotice({
  project,
  className,
}: {
  project: Pick<Project, "status">;
  className?: string;
}) {
  if (project.status !== "read-only" && project.status !== "archived") return null;
  return (
    <p
      role="status"
      className={`flex items-start gap-2 border border-warn/40 bg-warn/10 px-4 py-2 text-sm text-warn-fg ${className ?? "rounded-panel"}`}
      data-guide="project-status-notice"
    >
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
      <FormattedMessage
        {...(project.status === "read-only" ? messages.readOnly : messages.archived)}
      />
    </p>
  );
}
