/**
 * A project's key changes, for every member: who could open the project's data and when that
 * changed, in plain words, from its signed history as this browser replayed and verified it
 * (specs/ygg1 §14.3), each with the admin who approved it. Admins see the same changes on the
 * Members page too. Names: this account, the admins (any member may list them) and processors by
 * their manifest entry; anyone else by a short ID. For auditors, under "Technical details": the
 * signed records with their key fingerprints, and the project's audit log (every change to the
 * project, in the server's hash chain).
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
  changes: { id: "keyChanges.changes", defaultMessage: "Access changes" },
  changesLabel: { id: "keyChanges.changesLabel", defaultMessage: "Access changes, newest first" },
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
      <div className="border-t border-line p-3">{children}</div>
    </details>
  );
}

const PANEL = "flex min-h-0 min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4";

/** The access changes as a table, newest first, in plain words. */
function Changes({ projectId, names }: { projectId: string; names: ReadonlyMap<string, string> }) {
  const intl = useIntl();
  const history = useQuery(keyHistoryQuery(projectId));
  const name = (id: string | null) => (id ? (names.get(id) ?? id.slice(0, 8)) : "");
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
      <div className="-mx-4 -mb-4 min-h-0 overflow-auto border-t border-line">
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
                  {change.loggedAt
                    ? intl.formatDate(change.loggedAt, { dateStyle: "medium", timeStyle: "short" })
                    : "—"}
                </td>
                <td className="px-3 py-2">
                  <FormattedMessage
                    {...plainMessages[change.kind]}
                    values={{
                      subject: name(change.subjectId),
                      role: change.role ? roleName(change.role) : "",
                    }}
                  />
                </td>
                <td className="px-3 py-2 text-fg-muted">
                  {change.byServer ? intl.formatMessage(messages.server) : name(change.signer)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className={PANEL} data-guide="key-changes-list">
          <h2 className="text-sm font-semibold">
            <FormattedMessage {...messages.changes} />
          </h2>
          <Changes projectId={projectId} names={names} />
        </section>
        <section className={cn(PANEL, "overflow-y-auto")} data-guide="key-changes-technical">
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
