import { useQuery } from "@tanstack/react-query";
import { Badge, type BadgeTone } from "@yggdrasil/ui";
import { LifeBuoy, MapPin } from "lucide-react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
} from "react-intl";
import { FullAccessBadges } from "../processors/ProcessorBadges.tsx";
import { type Project, type ProjectStatus, sitesQuery } from "./data.ts";

export const statusMessages = defineMessages({
  shell: { id: "projects.status.shell", defaultMessage: "Shell" },
  keyed: { id: "projects.status.keyed", defaultMessage: "Keyed" },
  active: { id: "projects.status.active", defaultMessage: "Active" },
  "read-only": { id: "projects.status.readOnly", defaultMessage: "Read-only" },
  archived: { id: "projects.status.archived", defaultMessage: "Archived" },
  suspended: { id: "projects.status.suspended", defaultMessage: "Suspended" },
}) satisfies Record<ProjectStatus, MessageDescriptor>;

const statusTones: Record<ProjectStatus, BadgeTone> = {
  shell: "info",
  keyed: "info",
  active: "ok",
  "read-only": "warn",
  archived: "neutral",
  suspended: "error",
};

export const roleMessages = defineMessages({
  admin: { id: "projects.role.admin", defaultMessage: "Admin" },
  annotator: { id: "projects.role.annotator", defaultMessage: "Annotator" },
  viewer: { id: "projects.role.viewer", defaultMessage: "Viewer" },
});

const messages = defineMessages({
  recovery: { id: "projects.recoveryBadge", defaultMessage: "Recovery: re-share only" },
  allSites: { id: "projects.allSites", defaultMessage: "All sites" },
});

const siteMessage = defineMessage<{ site: string }>({
  id: "projects.site",
  defaultMessage: "Site: {site}",
});

export function StatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <Badge tone={statusTones[status]} data-guide="project-status">
      <FormattedMessage {...statusMessages[status]} />
    </Badge>
  );
}

/** A role name; roles other than the built-in ones show as their ID. */
export function RoleName({ role }: { role: string }) {
  const message = roleMessages[role as keyof typeof roleMessages];
  return message ? <FormattedMessage {...message} /> : role;
}

function SiteBadge({ projectId, siteId }: { projectId: string; siteId: string }) {
  const sites = useQuery(sitesQuery(projectId));
  const name = sites.data?.find((site) => site.id === siteId)?.name;
  return (
    <Badge data-guide="project-site">
      <MapPin aria-hidden />
      {name && <FormattedMessage {...siteMessage} values={{ site: name }} />}
    </Badge>
  );
}

/**
 * Status, the user's role and site, the recovery badge every project shows, and its processors
 * with full-project access (spec §8).
 */
export function ProjectBadges({ project }: { project: Project }) {
  const { membership } = project;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-guide="project-badges">
      <StatusBadge status={project.status} />
      {membership && (
        <Badge tone="ash" data-guide="project-role">
          <RoleName role={membership.role} />
        </Badge>
      )}
      {membership?.siteId ? (
        <SiteBadge projectId={project.id} siteId={membership.siteId} />
      ) : (
        membership && (
          <Badge data-guide="project-site">
            <MapPin aria-hidden />
            <FormattedMessage {...messages.allSites} />
          </Badge>
        )
      )}
      <Badge data-guide="project-recovery">
        <LifeBuoy aria-hidden />
        <FormattedMessage {...messages.recovery} />
      </Badge>
      {membership && <FullAccessBadges project={project} />}
    </div>
  );
}
