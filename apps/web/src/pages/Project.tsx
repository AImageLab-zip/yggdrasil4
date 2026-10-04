import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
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
import { ArrowLeft, Settings2, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import type { LogAlert } from "../crypto/service.ts";
import { errorMessage } from "../errors.ts";
import {
  asHex,
  asText,
  auditQuery,
  type EncryptedText,
  openedQuery,
  type Project,
  type ProjectKeys,
  projectKeysQuery,
  projectQuery,
  secretsQuery,
  type TextType,
} from "../projects/data.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";

const route = getRouteApi("/app/keys/projects/$projectId");

const messages = defineMessages({
  back: { id: "project.back", defaultMessage: "Projects" },
  notFound: {
    id: "project.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
  loading: { id: "project.loading", defaultMessage: "Loading the project…" },
  setUp: { id: "project.setUp", defaultMessage: "Set up the project" },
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
  recoveryTitle: { id: "project.recoveryTitle", defaultMessage: "Recovery: re-share only" },
  recoveryText: {
    id: "project.recoveryText",
    defaultMessage:
      "If you lose your keys, a project admin shares the project key with your new keys. If every admin loses access, nobody can recover the data, not even the operator.",
  },
  awaitingWrap: {
    id: "project.awaitingWrap",
    defaultMessage:
      "Your key for this project has not been shared yet. A project admin's app shares it the next time an admin opens the project.",
  },
  alertAdvice: {
    id: "project.alertAdvice",
    defaultMessage:
      "Key operations for this project are blocked in this browser. Tell a project admin, and compare safety codes with them before trusting the project again.",
  },
  auditLabel: { id: "project.auditLabel", defaultMessage: "Audit events" },
  auditLoading: { id: "project.auditLoading", defaultMessage: "Loading events…" },
  noEvents: { id: "project.noEvents", defaultMessage: "No events." },
  seq: { id: "project.seq", defaultMessage: "#" },
  when: { id: "project.when", defaultMessage: "When" },
  action: { id: "project.action", defaultMessage: "Action" },
  actor: { id: "project.actor", defaultMessage: "Actor" },
  reason: { id: "project.reason", defaultMessage: "Reason" },
  you: { id: "project.you", defaultMessage: "You" },
  system: { id: "project.system", defaultMessage: "System" },
});

const alertMessages = defineMessages({
  "root-changed": {
    id: "project.alert.rootChanged",
    defaultMessage:
      "The server now shows this project with a different origin than the one this browser pinned.",
  },
  fork: {
    id: "project.alert.fork",
    defaultMessage: "The server rewrote part of this project's signed history.",
  },
  rollback: {
    id: "project.alert.rollback",
    defaultMessage:
      "The server's copy of this project's signed history ends before what this browser verified.",
  },
  invalid: {
    id: "project.alert.invalid",
    defaultMessage:
      "New records in this project's signed history have bad signatures or break its rules.",
  },
}) satisfies Record<LogAlert, MessageDescriptor>;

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

function LogSummary({ keys }: { keys: UseQueryResult<ProjectKeys> }) {
  const intl = useIntl();
  const log = keys.data?.log;
  let body: ReactNode;
  if (keys.isError) body = <Failure error={keys.error} />;
  else if (!log) {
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
    </Section>
  );
}

/** A log alert, or the wait for the project key. */
function KeyNotice({ keys }: { keys: ProjectKeys | undefined }) {
  if (!keys) return null;
  if (keys.log.alert) {
    return (
      <div
        role="alert"
        className="flex gap-2 rounded-panel border border-error/40 bg-error/10 p-3 text-sm text-error-fg"
        data-guide="log-alert"
      >
        <ShieldAlert aria-hidden className="size-5 shrink-0" />
        <div className="flex flex-col gap-1">
          <p className="font-medium">
            <FormattedMessage {...alertMessages[keys.log.alert]} />
          </p>
          <p>
            <FormattedMessage {...messages.alertAdvice} />
          </p>
        </div>
      </div>
    );
  }
  if (keys.log.epoch > 0 && keys.epochs.length === 0) {
    return (
      <p
        role="status"
        className="rounded-panel border border-warn/40 bg-warn/10 p-3 text-sm text-warn-fg"
        data-guide="awaiting-wrap"
      >
        <FormattedMessage {...messages.awaitingWrap} />
      </p>
    );
  }
  return null;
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
      <LogSummary keys={keys} />
      <Section title={intl.formatMessage(messages.recoveryTitle)} guide="project-recovery-text">
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.recoveryText} />
        </p>
      </Section>
    </div>
  );
}

function AuditLog({ projectId }: { projectId: string }) {
  const intl = useIntl();
  const events = useQuery(auditQuery(projectId));
  const { data: me } = useQuery(meQuery);
  if (events.isError) return <Failure error={events.error} />;
  if (!events.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.auditLoading} />
      </p>
    );
  }
  return (
    <Table aria-label={intl.formatMessage(messages.auditLabel)} data-guide="audit-table">
      <TableHeader>
        <Column>{intl.formatMessage(messages.seq)}</Column>
        <Column>{intl.formatMessage(messages.when)}</Column>
        <Column isRowHeader>{intl.formatMessage(messages.action)}</Column>
        <Column>{intl.formatMessage(messages.actor)}</Column>
        <Column>{intl.formatMessage(messages.reason)}</Column>
      </TableHeader>
      <TableBody items={events.data} renderEmptyState={() => intl.formatMessage(messages.noEvents)}>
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
  );
}

/** A project's overview: status, decrypted texts and secrets, the verified log, the audit chain. */
export function ProjectPage() {
  const intl = useIntl();
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  const keys = useQuery({ ...projectKeysQuery(projectId), enabled: project.isSuccess });

  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <p role="alert" className="mx-auto max-w-3xl text-sm" data-guide="project-not-found">
        <FormattedMessage {...messages.notFound} />
      </p>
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
  const canSetUp =
    (data.status === "shell" || data.status === "keyed") &&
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
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">{data.title}</h1>
          <span className="font-mono text-xs text-fg-muted">{data.slug}</span>
          {data.summary && <p className="text-sm">{data.summary}</p>}
          <ProjectBadges project={data} />
        </div>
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
      </header>
      <KeyNotice keys={keys.data} />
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
          <AuditLog projectId={projectId} />
        </TabPanel>
      </Tabs>
    </div>
  );
}
