import { useQuery } from "@tanstack/react-query";
import { Badge, type BadgeTone } from "@yggdrasil/ui";
import { LifeBuoy, LockKeyhole, LockKeyholeOpen, MapPin } from "lucide-react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
} from "react-intl";
import { FullAccessBadges } from "../processors/ProcessorBadges.tsx";
import {
  isVisitor,
  type Project,
  type ProjectStatus,
  projectKeysQuery,
  sitesQuery,
} from "./data.ts";
import { DemoBadge } from "./demo.tsx";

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
  visitor: { id: "projects.role.visitor", defaultMessage: "Visitor" },
});

const messages = defineMessages({
  recovery: { id: "projects.recoveryBadge", defaultMessage: "Recovery: re-share only" },
  allSites: { id: "projects.allSites", defaultMessage: "All sites" },
  endToEnd: { id: "projects.endToEnd", defaultMessage: "End-to-end encrypted" },
  open: { id: "projects.open", defaultMessage: "Not end-to-end encrypted — public data" },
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
 * Whether the project is end-to-end encrypted or open (spec §8): the server's word, or the
 * verified log's when this browser has replayed it and it says open.
 */
export function EncryptionBadge({ project }: { project: Pick<Project, "id" | "open"> }) {
  // Only what this browser already verified: never a fetch, so lists stay cheap.
  const keys = useQuery({ ...projectKeysQuery(project.id), enabled: false });
  const log = keys.data?.log;
  const open = project.open || (!!log && !log.alert && log.open);
  return open ? (
    <Badge tone="warn" data-guide="project-encryption" data-open="true">
      <LockKeyholeOpen aria-hidden />
      <FormattedMessage {...messages.open} />
    </Badge>
  ) : (
    <Badge tone="ok" data-guide="project-encryption" data-open="false">
      <LockKeyhole aria-hidden />
      <FormattedMessage {...messages.endToEnd} />
    </Badge>
  );
}

/**
 * Status, the user's role and site, whether it is end-to-end encrypted, the recovery badge every project shows, and its processors
 * with full-project access (spec §8). A demo project says so; its visitors see the status, their
 * role and the encryption only (spec §9).
 */
export function ProjectBadges({ project }: { project: Project }) {
  const { membership } = project;
  if (isVisitor(project)) {
    return (
      <div className="flex flex-wrap items-center gap-1.5" data-guide="project-badges">
        <StatusBadge status={project.status} />
        <Badge tone="ash" data-guide="project-role">
          <FormattedMessage {...roleMessages.visitor} />
        </Badge>
        <DemoBadge project={project} />
        <EncryptionBadge project={project} />
      </div>
    );
  }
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
      <DemoBadge project={project} />
      <EncryptionBadge project={project} />
      <Badge data-guide="project-recovery">
        <LifeBuoy aria-hidden />
        <FormattedMessage {...messages.recovery} />
      </Badge>
      {membership && <FullAccessBadges project={project} />}
    </div>
  );
}
