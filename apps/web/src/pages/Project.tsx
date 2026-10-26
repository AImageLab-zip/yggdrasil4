import { type UseQueryResult, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { Tour } from "@yggdrasil/specs";
import {
  Button,
  buttonClasses,
  Cell,
  Column,
  Row,
  Tab,
  TabList,
  Table,
  TableBody,
  TableHeader,
  TabPanel,
  Tabs,
} from "@yggdrasil/ui";
import {
  Archive,
  ArrowLeft,
  BarChart3,
  Camera,
  Cpu,
  KeyRound,
  PackageOpen,
  PanelsTopLeft,
  Settings2,
  Upload,
  Users,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { projectRoleStep } from "../guides/generate.ts";
import { TOURS } from "../guides/tours.ts";
import { ActivationChecklist } from "../projects/ActivationChecklist.tsx";
import {
  asHex,
  asText,
  auditQuery,
  type EncryptedText,
  isVisitor,
  openedQuery,
  type Project,
  type ProjectKeys,
  projectKeysQuery,
  projectQuery,
  secretsQuery,
  type TextType,
} from "../projects/data.ts";
import { JoinRequestButton } from "../projects/demo.tsx";
import { TrustResets } from "../projects/KeyHistory.tsx";
import { alertMessages, KeyNotice } from "../projects/KeyNotice.tsx";
import { membersQuery } from "../projects/members.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectBanner } from "../projects/ProjectBanner.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";

const route = getRouteApi("/app/keys/projects/$projectId");

const messages = defineMessages({
  back: { id: "project.back", defaultMessage: "Projects" },
  keyChanges: { id: "project.keyChanges", defaultMessage: "Key changes" },
  notFound: {
    id: "project.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
  loading: { id: "project.loading", defaultMessage: "Loading the project…" },
  setUp: { id: "project.setUp", defaultMessage: "Set up the project" },
  manifest: { id: "project.manifest", defaultMessage: "Manifest" },
  workspace: { id: "project.workspace", defaultMessage: "Open the workspace" },
  upload: { id: "project.upload", defaultMessage: "Upload data" },
  members: { id: "project.members", defaultMessage: "Members" },
  processors: { id: "project.processors", defaultMessage: "Processors" },
  export: { id: "project.export", defaultMessage: "Export" },
  snapshots: { id: "project.snapshots", defaultMessage: "Snapshots" },
  statistics: { id: "project.statistics", defaultMessage: "Statistics" },
  archive: { id: "project.archive", defaultMessage: "Archive" },
  sections: { id: "project.sections", defaultMessage: "Project sections" },
  overview: { id: "project.overview", defaultMessage: "Overview" },
  audit: { id: "project.audit", defaultMessage: "Audit" },
  protocol: { id: "project.protocol", defaultMessage: "Protocol" },
  noProtocol: { id: "project.noProtocol", defaultMessage: "No protocol yet." },
  notes: { id: "project.notes", defaultMessage: "Notes" },
  noNotes: { id: "project.noNotes", defaultMessage: "No notes." },
  secrets: { id: "project.secrets", defaultMessage: "Project secrets" },
  secretsText: {
    id: "project.secretsText",
    defaultMessage: "Keys the project's tools share, such as the de-identification UID key.",
  },
  noSecrets: { id: "project.noSecrets", defaultMessage: "No project secrets." },
  decrypting: { id: "project.decrypting", defaultMessage: "Decrypting…" },
  notText: { id: "project.notText", defaultMessage: "The decrypted value is not text." },
  logTitle: { id: "project.logTitle", defaultMessage: "Signed history" },
  verifying: { id: "project.verifying", defaultMessage: "Verifying the signed history…" },
  noLog: {
    id: "project.noLog",
    defaultMessage: "No signed history yet: the project's creator starts it when setting it up.",
  },
  recoveryTitle: { id: "project.recoveryTitle", defaultMessage: "Recovery: re-share only" },
  recoveryText: {
    id: "project.recoveryText",
    defaultMessage:
      "If you lose your keys, a project admin shares the project key with your new keys. If every admin loses access, nobody can recover the data, not even the operator.",
  },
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

const logMessage = defineMessage<{ records: number; root: string; epoch: number; keys: number }>({
  id: "project.log",
  defaultMessage:
    "{records, plural, one {# record} other {# records}} verified in this browser. Origin {root}. Key epoch {epoch}; your app holds {keys, plural, =0 {no project keys} one {# key} other {# keys}}.",
});

function Section({
  title,
  children,
  guide,
}: {
  title: string;
  children: ReactNode;
  guide: string;
}) {
  return (
    <section className="flex flex-col gap-1.5" data-guide={guide}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Failure({ error }: { error: unknown }) {
  const intl = useIntl();
  return (
    <p role="alert" className="text-sm text-error-fg">
      {errorMessage(intl, error)}
    </p>
  );
}

/** Decrypts one encrypted value of the project and renders it. */
function Opened({
  projectId,
  value,
  type,
  render,
}: {
  projectId: string;
  value: EncryptedText;
  type: TextType;
  render: (bytes: Uint8Array) => ReactNode;
}) {
  const opened = useQuery(openedQuery(projectId, value, type));
  if (opened.isError) return <Failure error={opened.error} />;
  if (!opened.data) {
    return (
      <span className="text-sm text-fg-muted">
        <FormattedMessage {...messages.decrypting} />
      </span>
    );
  }
  return render(opened.data);
}

function Text({ bytes }: { bytes: Uint8Array }) {
  const text = asText(bytes);
  if (text === null) {
    return (
      <span className="text-sm text-fg-muted">
        <FormattedMessage {...messages.notText} />
      </span>
    );
  }
  return <p className="text-sm whitespace-pre-wrap">{text}</p>;
}

function ProjectText({
  project,
  value,
  empty,
  guide,
  title,
}: {
  project: Project;
  value: EncryptedText | null;
  empty: MessageDescriptor;
  guide: string;
  title: string;
}) {
  return (
    <Section title={title} guide={guide}>
      {value ? (
        <Opened
          projectId={project.id}
          value={value}
          type="project-text"
          render={(bytes) => <Text bytes={bytes} />}
        />
      ) : (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...empty} />
        </p>
      )}
    </Section>
  );
}

function Secrets({ projectId }: { projectId: string }) {
  const intl = useIntl();
  const secrets = useQuery(secretsQuery(projectId));
  return (
    <Section title={intl.formatMessage(messages.secrets)} guide="project-secrets">
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.secretsText} />
      </p>
      {secrets.isError && <Failure error={secrets.error} />}
      {secrets.data?.length === 0 && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noSecrets} />
        </p>
      )}
      {!!secrets.data?.length && (
        <dl className="flex flex-col gap-2">
          {secrets.data.map((secret) => (
            <div key={secret.name} className="flex flex-col gap-0.5" data-guide="project-secret">
              <dt className="font-mono text-xs font-medium">{secret.name}</dt>
              <dd>
                <Opened
                  projectId={projectId}
                  value={secret.value}
                  type="project-secret"
                  render={(bytes) => (
                    <code className="font-mono text-xs break-all">{asHex(bytes)}</code>
                  )}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Section>
  );
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

function LogSummary({ projectId, keys }: { projectId: string; keys: UseQueryResult<ProjectKeys> }) {
  const intl = useIntl();
  const log = keys.data?.log;
  let body: ReactNode;
  if (keys.isError) body = <Failure error={keys.error} />;
  else if (log === null) {
    body = (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.noLog} />
      </p>
    );
  } else if (!log) {
    body = (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.verifying} />
      </p>
    );
  } else if (log.alert) {
    body = (
      <p className="text-sm text-error-fg">
        <FormattedMessage {...alertMessages[log.alert]} />
      </p>
    );
  } else {
    const root = asHex(log.root.subarray(0, 8)).replace(/(.{4})(?!$)/g, "$1 ");
    body = (
      <p className="text-sm">
        <FormattedMessage
          {...logMessage}
          values={{
            records: log.head,
            root,
            epoch: log.epoch,
            keys: keys.data?.epochs.length ?? 0,
          }}
        />
      </p>
    );
  }
  return (
    <Section title={intl.formatMessage(messages.logTitle)} guide="log-status">
      {body}
      <TrustResets projectId={projectId} names={NO_NAMES} />
    </Section>
  );
}

function Overview({ project, keys }: { project: Project; keys: UseQueryResult<ProjectKeys> }) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-5">
      <ProjectText
        project={project}
        value={project.protocol}
        empty={messages.noProtocol}
        guide="project-protocol"
        title={intl.formatMessage(messages.protocol)}
      />
      <ProjectText
        project={project}
        value={project.notes}
        empty={messages.noNotes}
        guide="project-notes"
        title={intl.formatMessage(messages.notes)}
      />
      <Secrets projectId={project.id} />
      <LogSummary projectId={project.id} keys={keys} />
      <Section title={intl.formatMessage(messages.recoveryTitle)} guide="project-recovery-text">
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.recoveryText} />
        </p>
      </Section>
    </div>
  );
}

function AuditLog({ projectId, canReadMembers }: { projectId: string; canReadMembers: boolean }) {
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
                {intl.formatDate(event.occurredAt, { dateStyle: "medium", timeStyle: "short" })}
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
                    render={(bytes) => <Text bytes={bytes} />}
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

/** A project's overview: status, decrypted texts and secrets, the verified log, the audit chain. */
/**
 * A demo project as a demo account visiting it sees it (spec §9): its public fields and
 * protocol, the workspace, and a request to join; nothing of its members.
 */
function VisitorProject({ project }: { project: Project }) {
  const intl = useIntl();
  const hasData =
    project.status === "active" || project.status === "read-only" || project.status === "archived";
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <Link
        to="/"
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-col gap-4">
        <ProjectBanner project={project} className="w-full" />
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">{project.title}</h1>
          <span className="font-mono text-xs text-fg-muted">{project.slug}</span>
          {project.summary && <p className="text-sm">{project.summary}</p>}
          <ProjectBadges project={project} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasData && (
            <Link
              to="/projects/$projectId/workspace"
              params={{ projectId: project.id }}
              className={`${buttonClasses("primary")} hover:bg-ash-700 focus-visible:focus-ring`}
              data-guide="project-workspace"
            >
              <PanelsTopLeft aria-hidden />
              <FormattedMessage {...messages.workspace} />
            </Link>
          )}
          <JoinRequestButton project={project} />
        </div>
      </header>
      <ProjectText
        project={project}
        value={project.protocol}
        empty={messages.noProtocol}
        guide="project-protocol"
        title={intl.formatMessage(messages.protocol)}
      />
    </div>
  );
}

export function ProjectPage() {
  const intl = useIntl();
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  const keys = useQuery({ ...projectKeysQuery(projectId), enabled: project.isSuccess });
  // The tour starts with what the reader's role does here; first-run offers differ by role.
  const role = project.data?.membership?.role;
  const tour = useMemo(
    (): Tour => ({ id: "project", steps: [projectRoleStep(role), ...TOURS.project.steps] }),
    [role],
  );
  usePageGuide(tour, role && `project.${role}`);

  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p role="alert" className="mx-auto max-w-3xl text-sm" data-guide="project-not-found">
          <FormattedMessage {...messages.notFound} />
        </p>
        <ProjectForgotten projectId={projectId} />
      </div>
    );
  }
  if (project.isError) return <Failure error={project.error} />;
  if (!project.data) {
    return (
      <p role="status" className="mx-auto max-w-3xl text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  const data = project.data;
  if (isVisitor(data)) return <VisitorProject project={data} />;
  const hasData =
    data.status === "active" || data.status === "read-only" || data.status === "archived";
  const canSetUp =
    (data.status === "shell" || data.status === "keyed") &&
    !!data.membership?.permissions.includes("manifest.edit");
  // Edits after publishing go through the setup wizard too.
  const canEditManifest =
    data.status === "active" &&
    (data.manifestVersion ?? 0) > 0 &&
    !!data.membership?.permissions.includes("manifest.edit");
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <Link
        to="/"
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-col gap-4">
        <ProjectBanner project={data} className="w-full" />
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">{data.title}</h1>
          <span className="font-mono text-xs text-fg-muted">{data.slug}</span>
          {data.summary && <p className="text-sm">{data.summary}</p>}
          <ProjectBadges project={data} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.membership?.permissions.includes("members.manage") && (
            <Link
              to="/projects/$projectId/members"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-members"
            >
              <Users aria-hidden />
              <FormattedMessage {...messages.members} />
            </Link>
          )}
          {!data.membership?.permissions.includes("members.manage") && data.epoch > 0 && (
            <Link
              to="/projects/$projectId/key-changes"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-key-changes"
            >
              <KeyRound aria-hidden />
              <FormattedMessage {...messages.keyChanges} />
            </Link>
          )}
          {hasData && (data.manifestVersion ?? 0) > 0 && (
            <Link
              to="/projects/$projectId/processors"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-processors"
            >
              <Cpu aria-hidden />
              <FormattedMessage {...messages.processors} />
            </Link>
          )}
          {hasData && (data.manifestVersion ?? 0) > 0 && (
            <Link
              to="/projects/$projectId/statistics"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-statistics"
            >
              <BarChart3 aria-hidden />
              <FormattedMessage {...messages.statistics} />
            </Link>
          )}
          {hasData && (data.manifestVersion ?? 0) > 1 && (
            <Link
              to="/projects/$projectId/archive"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-archive"
            >
              <Archive aria-hidden />
              <FormattedMessage {...messages.archive} />
            </Link>
          )}
          {hasData && data.membership?.permissions.includes("data.export") && (
            <Link
              to="/projects/$projectId/export"
              params={{ projectId }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-export"
            >
              <PackageOpen aria-hidden />
              <FormattedMessage {...messages.export} />
            </Link>
          )}
          {hasData &&
            data.membership?.permissions.includes("data.export") &&
            (data.manifestVersion ?? 0) > 0 && (
              <Link
                to="/projects/$projectId/snapshots"
                params={{ projectId }}
                className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
                data-guide="project-snapshots"
              >
                <Camera aria-hidden />
                <FormattedMessage {...messages.snapshots} />
              </Link>
            )}
          {hasData && (
            <Link
              to="/projects/$projectId/workspace"
              params={{ projectId }}
              className={`${buttonClasses("primary")} hover:bg-ash-700 focus-visible:focus-ring`}
              data-guide="project-workspace"
            >
              <PanelsTopLeft aria-hidden />
              <FormattedMessage {...messages.workspace} />
            </Link>
          )}
          {data.status === "active" &&
            data.manifestVersion !== null &&
            data.membership?.permissions.includes("data.upload") && (
              <Link
                to="/projects/$projectId/upload"
                params={{ projectId }}
                className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
                data-guide="project-upload"
              >
                <Upload aria-hidden />
                <FormattedMessage {...messages.upload} />
              </Link>
            )}
          {canSetUp && (
            <Link
              to="/projects/$projectId/setup"
              params={{ projectId }}
              className={`${buttonClasses("primary")} hover:bg-ash-700 focus-visible:focus-ring`}
              data-guide="project-setup"
            >
              <Settings2 aria-hidden />
              <FormattedMessage {...messages.setUp} />
            </Link>
          )}
          {canEditManifest && (
            <Link
              to="/projects/$projectId/setup"
              params={{ projectId }}
              search={{ step: "review" }}
              className={`${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`}
              data-guide="project-manifest"
            >
              <Settings2 aria-hidden />
              <FormattedMessage {...messages.manifest} />
            </Link>
          )}
        </div>
      </header>
      <ActivationChecklist project={data} />
      <KeyNotice projectId={projectId} keys={keys.data} />
      <Tabs>
        <TabList aria-label={intl.formatMessage(messages.sections)}>
          <Tab id="overview" data-guide="tab-overview">
            <FormattedMessage {...messages.overview} />
          </Tab>
          <Tab id="audit" data-guide="tab-audit">
            <FormattedMessage {...messages.audit} />
          </Tab>
        </TabList>
        <TabPanel id="overview">
          <Overview project={data} keys={keys} />
        </TabPanel>
        <TabPanel id="audit">
          <AuditLog
            projectId={projectId}
            canReadMembers={!!data.membership?.permissions.includes("usage.read")}
          />
        </TabPanel>
      </Tabs>
    </div>
  );
}
