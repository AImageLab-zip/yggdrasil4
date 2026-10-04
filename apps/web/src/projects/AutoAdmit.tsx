import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { defineMessage, useIntl } from "react-intl";
import { toasts } from "../toasts.ts";
import { type Project, type ProjectStatus, projectsQuery } from "./data.ts";
import { autoAdmitQuery } from "./members.ts";

const sharedMessage = defineMessage<{ emails: string; project: string }>({
  id: "autoAdmit.shared",
  defaultMessage: "Project key of {project} shared with {emails}.",
});

/** Statuses in which admins manage members (the server's `members.manage`). */
const MANAGED: readonly ProjectStatus[] = ["shell", "keyed", "active", "read-only"];

function ProjectAutoAdmit({ project }: { project: Project }) {
  const intl = useIntl();
  const { data } = useQuery(autoAdmitQuery(project.id));
  useEffect(() => {
    if (!data?.length) return;
    const emails = intl.formatList(data, { type: "conjunction" });
    toasts.add(
      { title: intl.formatMessage(sharedMessage, { emails, project: project.title }), tone: "ok" },
      { timeout: 8000 },
    );
  }, [data, intl, project.title]);
  return null;
}

/**
 * Shares project keys with new invitees whenever an admin's app opens (spec §9): for every keyed
 * project the user manages, the worker admits the invitees it may admit without asking. Renders
 * nothing but a toast for each share.
 */
export function AutoAdmit() {
  const { data: projects } = useQuery(projectsQuery);
  const managed = (projects ?? []).filter(
    (project) =>
      project.epoch > 0 &&
      MANAGED.includes(project.status) &&
      !!project.membership?.permissions.includes("members.manage"),
  );
  return managed.map((project) => <ProjectAutoAdmit key={project.id} project={project} />);
}
