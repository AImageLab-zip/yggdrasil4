import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { Tour } from "@yggdrasil/specs";
import { Button, cn } from "@yggdrasil/ui";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { projectRoleStep } from "../guides/generate.ts";
import { TOURS } from "../guides/tours.ts";
import { ActivationChecklist } from "../projects/ActivationChecklist.tsx";
import {
  asHex,
  asText,
  type EncryptedText,
  isVisitor,
  type Project,
  type ProjectKeys,
  projectKeysQuery,
  projectQuery,
  secretsQuery,
} from "../projects/data.ts";
import { JoinRequestButton } from "../projects/demo.tsx";
import { hasData, projectPages } from "../projects/home.ts";
import { TrustResets } from "../projects/KeyHistory.tsx";
import { alertMessages, KeyNotice } from "../projects/KeyNotice.tsx";
import { NeedItem } from "../projects/NeedItem.tsx";
import { sortNeeds, useNeeds } from "../projects/needs.ts";
import { DecryptedText, Failure, Opened } from "../projects/Opened.tsx";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectBanner } from "../projects/ProjectBanner.tsx";
import {
  Card,
  ProgressCard,
  ProjectAction,
  ProjectFigures,
  ReadersCard,
  SetUpNote,
  WorkspaceLink,
} from "../projects/ProjectHome.tsx";
import { ProjectUnavailable, projectUnavailable } from "../projects/ProjectState.tsx";
import { StatusNotice } from "../projects/StatusNotice.tsx";

const route = getRouteApi("/app/keys/projects/$projectId");

const messages = defineMessages({
  about: { id: "project.about", defaultMessage: "About" },
  needs: { id: "project.needs", defaultMessage: "Needs attention" },
  noAbout: {
    id: "project.noAbout",
    defaultMessage: "No protocol or notes yet.",
  },
  loading: { id: "project.loading", defaultMessage: "Loading the project…" },
  protocol: { id: "project.protocol", defaultMessage: "Protocol" },
  notes: { id: "project.notes", defaultMessage: "Notes" },
  showAll: { id: "project.showAll", defaultMessage: "Show all" },
  showLess: { id: "project.showLess", defaultMessage: "Show less" },
  secrets: { id: "project.secrets", defaultMessage: "Project secrets" },
  secretsText: {
    id: "project.secretsText",
    defaultMessage:
      "Keys the app uses for you, e.g. to replace patient IDs with pseudonyms on upload. Nobody needs to type them.",
  },
  noSecrets: { id: "project.noSecrets", defaultMessage: "No project secrets." },
  logTitle: { id: "project.logTitle", defaultMessage: "Signed history" },
  verifying: { id: "project.verifying", defaultMessage: "Verifying history…" },
  noLog: {
    id: "project.noLog",
    defaultMessage: "No signed history yet.",
  },
  details: { id: "project.details", defaultMessage: "Keys and signed history" },
  reveal: { id: "project.secretReveal", defaultMessage: "Show" },
  hide: { id: "project.secretHide", defaultMessage: "Hide" },
  verified: { id: "project.historyVerified", defaultMessage: "History verified" },
  keyChanges: { id: "project.openKeyChanges", defaultMessage: "Open key changes" },
});

const logMessage = defineMessage<{ records: number; root: string; epoch: number; keys: number }>({
  id: "project.log",
  defaultMessage:
    "{records, plural, one {# record} other {# records}} verified. Origin {root}. Key version {epoch}; {keys, plural, =0 {no keys held} one {# key held} other {# keys held}}.",
});

function Section({
  title,
  children,
  guide,
  level = 2,
}: {
  title: string;
  children: ReactNode;
  guide: string;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className="flex min-w-0 flex-col gap-1" data-guide={guide}>
      <Heading className="text-sm font-semibold">{title}</Heading>
      {children}
    </section>
  );
}

/** Decrypted text in three lines, with "Show all" when it holds more. */
function ClampedText({ bytes }: { bytes: Uint8Array }) {
  const text = asText(bytes);
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || open) return;
    const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);
  if (text === null) return <DecryptedText bytes={bytes} />;
  return (
    <>
      <p ref={ref} className={cn("text-sm whitespace-pre-wrap", !open && "line-clamp-3")}>
        {text}
      </p>
      {(overflows || open) && (
        <Button
          variant="ghost"
          className="h-auto self-start px-0 text-xs text-fg-muted hover:text-fg"
          onPress={() => setOpen(!open)}
          aria-expanded={open}
        >
          <FormattedMessage {...(open ? messages.showLess : messages.showAll)} />
        </Button>
      )}
    </>
  );
}

/** The project's protocol or notes, decrypted; nothing when unset. */
function ProjectText({
  project,
  value,
  guide,
  title,
}: {
  project: Project;
  value: EncryptedText | null;
  guide: string;
  title: string;
}) {
  if (!value) return null;
  return (
    <Section title={title} guide={guide}>
      <Opened
        projectId={project.id}
        value={value}
        type="project-text"
        render={(bytes) => <ClampedText bytes={bytes} />}
      />
    </Section>
  );
}

/** Protocol and notes side by side, when the project has them. */
function ProjectTexts({ project, notes = true }: { project: Project; notes?: boolean }) {
  const intl = useIntl();
  const shown = notes ? [project.protocol, project.notes] : [project.protocol];
  if (!shown.some(Boolean)) return null;
  return (
    <div className="flex flex-col gap-3">
      <ProjectText
        project={project}
        value={project.protocol}
        guide="project-protocol"
        title={intl.formatMessage(messages.protocol)}
      />
      {notes && (
        <ProjectText
          project={project}
          value={project.notes}
          guide="project-notes"
          title={intl.formatMessage(messages.notes)}
        />
      )}
    </div>
  );
}

/** A secret, masked until asked for: decrypted only once shown. */
function MaskedSecret({ projectId, value }: { projectId: string; value: EncryptedText }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-start gap-2">
      {shown ? (
        <Opened
          projectId={projectId}
          value={value}
          type="project-secret"
          render={(bytes) => <code className="font-mono text-xs break-all">{asHex(bytes)}</code>}
        />
      ) : (
        <code className="font-mono text-xs text-fg-muted" aria-hidden>
          ••••••••
        </code>
      )}
      <Button
        variant="ghost"
        className="h-auto shrink-0 px-1 text-xs text-fg-muted hover:text-fg"
        onPress={() => setShown(!shown)}
        aria-expanded={shown}
      >
        <FormattedMessage {...(shown ? messages.hide : messages.reveal)} />
      </Button>
    </div>
  );
}

function Secrets({ projectId }: { projectId: string }) {
  const intl = useIntl();
  const secrets = useQuery(secretsQuery(projectId));
  return (
    <Section title={intl.formatMessage(messages.secrets)} guide="project-secrets" level={3}>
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
                <MaskedSecret projectId={projectId} value={secret.value} />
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
    <Section title={intl.formatMessage(messages.logTitle)} guide="log-status" level={3}>
      {body}
      <TrustResets projectId={projectId} names={NO_NAMES} />
    </Section>
  );
}

const keyChangesLink =
  "rounded-control text-xs text-fg-muted underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:focus-ring";

/**
 * The project's secrets and verified log, folded at the bottom of the page, for admins; other
 * members get one line on the history and a link to Key changes, where the history lives.
 */
function Details({ project, keys }: { project: Project; keys: UseQueryResult<ProjectKeys> }) {
  if (!project.membership?.permissions.includes("members.manage")) {
    const log = keys.data?.log;
    return (
      <p
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
        data-guide="project-details"
      >
        {log && !log.alert && (
          <span className="flex items-center gap-1.5">
            <ShieldCheck aria-hidden className="size-4 shrink-0 text-ash-700" />
            <FormattedMessage {...messages.verified} />
          </span>
        )}
        <Link
          to="/projects/$projectId/key-changes"
          params={{ projectId: project.id }}
          className={keyChangesLink}
        >
          <FormattedMessage {...messages.keyChanges} />
        </Link>
      </p>
    );
  }
  return (
    <details className="group rounded-panel border border-line" data-guide="project-details">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-panel px-3 py-2 text-sm outline-none select-none hover:bg-subtle focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-90 motion-reduce:transition-none rtl:-scale-x-100 rtl:group-open:-rotate-90"
        />
        <ShieldCheck aria-hidden className="size-4 shrink-0 text-ash-700" />
        <span className="font-medium">
          <FormattedMessage {...messages.details} />
        </span>
      </summary>
      <div className="flex flex-col gap-5 border-t border-line p-3">
        <Secrets projectId={project.id} />
        <LogSummary projectId={project.id} keys={keys} />
        <Link
          to="/projects/$projectId/key-changes"
          params={{ projectId: project.id }}
          className={cn(keyChangesLink, "self-start")}
        >
          <FormattedMessage {...messages.keyChanges} />
        </Link>
      </div>
    </details>
  );
}

/**
 * What waits in this project for this member: Home's "Needs you" lines (`projects/needs.ts`,
 * each kind asked only where the member's permissions allow it, with Home's queries), and
 * nothing at all when nothing waits, so that the page keeps to one screen (spec §12).
 */
export function ProjectNeeds({ project }: { project: Project }) {
  const intl = useIntl();
  const projects = useMemo(() => [project], [project]);
  const { needs } = useNeeds(projects);
  // An unfinished setup is the header's own action here.
  const shown = useMemo(
    () => sortNeeds(needs, intl.locale).filter((need) => need.kind !== "setup"),
    [needs, intl.locale],
  );
  if (shown.length === 0) return null;
  return (
    <Card title={<FormattedMessage {...messages.needs} />} guide="project-needs">
      <ul aria-label={intl.formatMessage(messages.needs)}>
        {shown.map((need) => (
          <NeedItem key={need.kind} need={need} inProject />
        ))}
      </ul>
    </Card>
  );
}

/** The banner beside the title, summary and badges, with the main action at the end. */
function Header({ project, children }: { project: Project; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
      <ProjectBanner project={project} className="w-40 shrink-0 max-lg:hidden" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1 className="text-2xl font-semibold">{project.title}</h1>
          <span className="font-mono text-xs text-fg-muted">{project.slug}</span>
        </div>
        {project.summary && <p className="line-clamp-2 text-sm">{project.summary}</p>}
        <ProjectBadges project={project} />
      </div>
      {children && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 lg:justify-end">{children}</div>
      )}
    </header>
  );
}

/**
 * A demo project as a demo account visiting it sees it (spec §9): its public fields and
 * protocol, the workspace, and a request to join; nothing of its members.
 */
function VisitorProject({ project }: { project: Project }) {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <Header project={project}>
        <JoinRequestButton project={project} />
        {hasData(project) && <WorkspaceLink projectId={project.id} />}
      </Header>
      <ProjectTexts project={project} notes={false} />
    </div>
  );
}

/**
 * A project's home: its header, the workspace with the annotation progress, the pages the
 * member's role may open, the protocol and notes when set, and the keys and signed history
 * folded below. The audit log is on the Key changes page.
 */
export function ProjectPage() {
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

  if (projectUnavailable(project.error)) {
    return <ProjectUnavailable projectId={projectId} error={project.error} />;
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
  const progress = hasData(data) && !!data.membership?.permissions.includes("data.read");
  const readers = progress && !!data.membership?.permissions.includes("usage.read");
  return (
    <div className="mx-auto flex h-full w-full max-w-[120rem] flex-col gap-4">
      <Header project={data}>
        <ProjectAction project={data} />
      </Header>
      <StatusNotice project={data} />
      <SetUpNote project={data} />
      <ActivationChecklist project={data} />
      <KeyNotice projectId={projectId} keys={keys.data} />
      <ProjectFigures project={data} pages={projectPages(data)} />
      <ProjectNeeds project={data} />
      <div
        className={cn(
          "grid min-h-[24rem] flex-1 gap-4 lg:grid-cols-3",
          readers && "lg:grid-rows-[auto_minmax(0,1fr)]",
        )}
      >
        {progress && (
          <ProgressCard
            project={data}
            className={cn("lg:col-span-2", readers ? "lg:max-h-72" : "lg:self-start")}
          />
        )}
        <Card
          title={<FormattedMessage {...messages.about} />}
          className={cn(
            "overflow-y-auto",
            progress ? (readers ? "lg:row-span-2" : undefined) : "lg:col-span-3",
          )}
          guide="project-about"
        >
          {data.protocol || data.notes ? (
            <ProjectTexts project={data} />
          ) : (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.noAbout} />
            </p>
          )}
          <Details project={data} keys={keys} />
        </Card>
        {readers && <ReadersCard project={data} className="lg:col-span-2" />}
      </div>
    </div>
  );
}
