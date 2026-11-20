/**
 * A project's key changes, for every member: who could open the project's data and when that
 * changed, in plain words, from its signed history as this browser replayed and verified it
 * (specs/ygg1 §14.3), each with the admin who approved it. Admins see the same changes on the
 * People page's members too. Names: this account, the admins (any member may list them) and
 * processors by their manifest entry; anyone else as "Member N", numbered in the order they first
 * appear (never an ID: UUIDv7 prefixes are shared by accounts made in the same minute). For
 * auditors, under "Technical details", below the table: the signed records with their key
 * fingerprints, and the project's audit log (every change to the project, in the server's hash
 * chain).
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { cn } from "@yggdrasil/ui";
import { ChevronRight, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { meQuery } from "../auth/session.ts";
import type { KeyChange } from "../crypto/trust.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { DateTime } from "../i18n/DateTime.tsx";
import { AuditLog } from "../projects/AuditLog.tsx";
import { projectKeysQuery, projectQuery } from "../projects/data.ts";
import { KeyHistory } from "../projects/KeyHistory.tsx";
import { KeyNotice } from "../projects/KeyNotice.tsx";
import { membersQuery } from "../projects/members.ts";
import { roleMessages } from "../projects/ProjectBadges.tsx";
import { adminsQuery, keyHistoryQuery } from "../projects/trust.ts";

const route = getRouteApi("/app/keys/projects/$projectId/key-changes");

const messages = defineMessages({
  title: { id: "keyChanges.title", defaultMessage: "Key changes" },
  intro: {
    id: "keyChanges.intro",
    defaultMessage: "Who can open the data, and who approved it.",
  },
  changes: { id: "keyChanges.changes", defaultMessage: "Who got or lost access" },
  changesLabel: { id: "keyChanges.changesLabel", defaultMessage: "Key changes, newest first" },
  when: { id: "keyChanges.when", defaultMessage: "When" },
  what: { id: "keyChanges.what", defaultMessage: "What happened" },
  approvedBy: { id: "keyChanges.approvedBy", defaultMessage: "Approved by" },
  server: { id: "keyChanges.server", defaultMessage: "The server (open project)" },
  checked: {
    id: "keyChanges.checked",
    defaultMessage: "All signatures valid.",
  },
  loading: { id: "keyChanges.loading", defaultMessage: "Checking the history…" },
  none: { id: "keyChanges.none", defaultMessage: "No access changes yet." },
  technical: { id: "keyChanges.technical", defaultMessage: "Technical details" },
  technicalHelp: {
    id: "keyChanges.technicalHelp",
    defaultMessage: "Signed records and audit log.",
  },
  records: { id: "keyChanges.records", defaultMessage: "Signed records" },
  audit: { id: "keyChanges.audit", defaultMessage: "Audit log" },
  you: { id: "keyChanges.you", defaultMessage: "You" },
});

const memberLabel = defineMessage<{ number: number }>({
  id: "keyChanges.member",
  defaultMessage: "Member {number, number}",
});

const firstEpoch: MessageDescriptor = defineMessage({
  id: "keyChanges.plain.firstEpoch",
  defaultMessage: "The first project key was made",
});

/** Each change in plain words: no keys, records or epochs. */
const plainMessages: Record<KeyChange["kind"], MessageDescriptor> = {
  founded: defineMessage<{ subject: string }>({
    id: "keyChanges.plain.founded",
    defaultMessage: "{subject} started the project",
  }),
  admitted: defineMessage<{ subject: string; role: string }>({
    id: "keyChanges.plain.admitted",
    defaultMessage: "{subject} joined as {role}",
  }),
  "key-changed": defineMessage<{ subject: string }>({
    id: "keyChanges.plain.keyChanged",
    defaultMessage: "{subject} set up new keys",
  }),
  "role-changed": defineMessage<{ subject: string; role: string }>({
    id: "keyChanges.plain.roleChanged",
    defaultMessage: "{subject} became {role}",
  }),
  removed: defineMessage<{ subject: string }>({
    id: "keyChanges.plain.removed",
    defaultMessage: "{subject} removed: no access to new data",
  }),
  "invitation-revoked": defineMessage({
    id: "keyChanges.plain.invitationRevoked",
    defaultMessage: "An invitation was withdrawn",
  }),
  epoch: defineMessage({
    id: "keyChanges.plain.epoch",
    defaultMessage: "The project key was renewed",
  }),
  "processor-registered": defineMessage<{ subject: string }>({
    id: "keyChanges.plain.processorRegistered",
    defaultMessage: "Processor {subject} was connected",
  }),
  "processor-removed": defineMessage<{ subject: string }>({
    id: "keyChanges.plain.processorRemoved",
    defaultMessage: "Processor {subject} was removed",
  }),
  opened: defineMessage({
    id: "keyChanges.plain.opened",
    defaultMessage: "Project opened: the server can share its key",
  }),
  "server-signer": defineMessage({
    id: "keyChanges.plain.serverSigner",
    defaultMessage: "The server may admit people",
  }),
};

/** A disclosure for auditors, closed at first. */
function Disclosure({
  title,
  guide,
  children,
}: {
  title: ReactNode;
  guide: string;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-control border border-line" data-guide={guide}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-control px-3 py-2 text-sm font-medium outline-none select-none hover:bg-subtle focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-90 motion-reduce:transition-none rtl:-scale-x-100 rtl:group-open:-rotate-90"
        />
        {title}
      </summary>
      <div className="overflow-x-auto border-t border-line p-3">{children}</div>
    </details>
  );
}

const PANEL = "flex min-h-0 min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4";

/** The access changes as a table, newest first, in plain words. */
function Changes({ projectId, names }: { projectId: string; names: ReadonlyMap<string, string> }) {
  const intl = useIntl();
  const history = useQuery(keyHistoryQuery(projectId));
  const name = (id: string | null) => (id ? (names.get(id) ?? labels.get(id) ?? "") : "");
  const roleName = (role: string) =>
    role in roleMessages
      ? intl.formatMessage(roleMessages[role as keyof typeof roleMessages])
      : role;
  if (history.isError) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, history.error)}
      </p>
    );
  }
  if (!history.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  // People the page cannot name, numbered in the order the history first mentions them.
  const labels = new Map<string, string>();
  for (const change of history.data.changes) {
    for (const id of [change.subjectId, change.byServer ? null : change.signer]) {
      if (!id || names.has(id) || labels.has(id) || change.kind === "invitation-revoked") continue;
      if (change.kind.startsWith("processor-") && id === change.subjectId) continue;
      labels.set(id, intl.formatMessage(memberLabel, { number: labels.size + 1 }));
    }
  }
  const firstEpochSeq = history.data.changes.find((change) => change.kind === "epoch")?.seq;
  const changes = [...history.data.changes].reverse();
  if (changes.length === 0) {
    return (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.none} />
      </p>
    );
  }
  const th = "px-3 py-2 text-start font-medium whitespace-nowrap";
  return (
    <>
      <p className="flex items-center gap-1.5 text-xs text-ok-fg" data-guide="key-changes-checked">
        <ShieldCheck aria-hidden className="size-4 shrink-0" />
        <FormattedMessage {...messages.checked} />
      </p>
      <section
        className="-mx-4 -mb-4 min-h-0 overflow-auto border-t border-line outline-none focus-visible:focus-ring"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the table scrolls, so it scrolls by keyboard too
        tabIndex={0}
        aria-label={intl.formatMessage(messages.changesLabel)}
      >
        <table className="w-full text-sm" aria-label={intl.formatMessage(messages.changesLabel)}>
          <thead className="sticky top-0 z-10 border-b border-line-strong bg-surface text-xs text-fg-muted">
            <tr>
              <th scope="col" className={th}>
                <FormattedMessage {...messages.when} />
              </th>
              <th scope="col" className={th}>
                <FormattedMessage {...messages.what} />
              </th>
              <th scope="col" className={th}>
                <FormattedMessage {...messages.approvedBy} />
              </th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr
                key={change.seq}
                className="border-b border-line last:border-0 hover:bg-subtle"
                data-guide="key-change"
                data-kind={change.kind}
              >
                <td className="px-3 py-2 whitespace-nowrap text-fg-muted">
                  {change.loggedAt ? <DateTime value={change.loggedAt} /> : "—"}
                </td>
                <td className="px-3 py-2">
                  <FormattedMessage
                    {...(change.seq === firstEpochSeq ? firstEpoch : plainMessages[change.kind])}
                    values={{
                      subject: name(change.subjectId),
                      role: change.role ? roleName(change.role) : "",
                    }}
                  />
                </td>
                <td className="px-3 py-2 text-fg-muted">
                  {change.byServer
                    ? intl.formatMessage(messages.server)
                    : // Nobody approves their own start of the project.
                      change.signer === change.subjectId
                      ? "—"
                      : name(change.signer)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

export function KeyChangesPage() {
  usePageGuide(TOURS["key-changes"]);
  const intl = useIntl();
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  const keys = useQuery(projectKeysQuery(projectId));
  const admins = useQuery(adminsQuery(projectId));
  // Admins name every member (the member list is theirs); others see admins and short IDs.
  const members = useQuery({
    ...membersQuery(projectId),
    enabled: !!project.data?.membership?.permissions.includes("usage.read"),
  });
  const me = useQuery(meQuery);
  const names = new Map<string, string>();
  const log = keys.data?.log;
  if (log && !log.alert) for (const p of log.processors) names.set(p.id, p.entryId);
  for (const member of members.data ?? []) names.set(member.userId, member.email);
  for (const admin of admins.data ?? []) names.set(admin.keys.userId, admin.email);
  if (me.data) names.set(me.data.id, intl.formatMessage(messages.you));
  const technicalNames = new Map(names);
  if (me.data) technicalNames.set(me.data.id, me.data.email);
  return (
    <div className="mx-auto flex h-full w-full max-w-[120rem] flex-col gap-3">
      <header
        className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        data-guide="key-changes-page"
      >
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      <KeyNotice projectId={projectId} keys={keys.data} />
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <section className={cn(PANEL, "min-h-48 flex-1")} data-guide="key-changes-list">
          <h2 className="text-sm font-semibold">
            <FormattedMessage {...messages.changes} />
          </h2>
          <Changes projectId={projectId} names={names} />
        </section>
        <section
          className={cn(PANEL, "max-h-[60%] shrink-0 overflow-y-auto")}
          data-guide="key-changes-technical"
        >
          <h2 className="text-sm font-semibold">
            <FormattedMessage {...messages.technical} />
          </h2>
          <p className="text-xs text-fg-muted">
            <FormattedMessage {...messages.technicalHelp} />
          </p>
          <Disclosure
            title={<FormattedMessage {...messages.records} />}
            guide="key-changes-records"
          >
            <KeyHistory projectId={projectId} names={technicalNames} />
          </Disclosure>
          <Disclosure title={<FormattedMessage {...messages.audit} />} guide="audit-log">
            <AuditLog
              projectId={projectId}
              canReadMembers={!!project.data?.membership?.permissions.includes("usage.read")}
            />
          </Disclosure>
        </section>
      </div>
    </div>
  );
}
