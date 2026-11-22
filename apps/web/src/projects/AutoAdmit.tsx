import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { defineMessage, useIntl } from "react-intl";
import { toasts } from "../toasts.ts";
import { type Project, type ProjectStatus, projectsQuery } from "./data.ts";
import { admissionsQuery, autoAdmitQuery, type Member } from "./members.ts";

const sharedMessage = defineMessage<{ emails: string; project: string }>({
  id: "autoAdmit.shared",
  defaultMessage: "{emails} can now open {project}.",
});

/** Statuses in which admins manage members (the server's `members.manage`). */
const MANAGED: readonly ProjectStatus[] = ["shell", "keyed", "active", "read-only"];

function ProjectAutoAdmit({ project, waiting }: { project: Project; waiting: readonly Member[] }) {
  const intl = useIntl();
  const { data } = useQuery(autoAdmitQuery(project.id, waiting));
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
 * Shares project keys with new invitees whenever an admin's app opens (spec §9): the server
 * says who waits in each project the user manages (`admissionsQuery`), and for those projects
 * only, the worker admits the invitees it may admit without asking. Renders nothing but a toast
 * for each share.
 */
export function AutoAdmit() {
  const { data: projects } = useQuery(projectsQuery);
  const { data: admissions } = useQuery(admissionsQuery);
  const byId = new Map((projects ?? []).map((project) => [project.id, project] as const));
  return (admissions ?? []).flatMap(({ projectId, members }) => {
    const project = byId.get(projectId);
    const managed =
      !!project &&
      project.epoch > 0 &&
      MANAGED.includes(project.status) &&
      !!project.membership?.permissions.includes("members.manage");
    return managed && members.length > 0
      ? [<ProjectAutoAdmit key={projectId} project={project} waiting={members} />]
      : [];
  });
}
