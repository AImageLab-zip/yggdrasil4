/**
 * A project's key changes for every member: what the signed log changed about members'
 * and processors' keys, each with the admin who signed it, as this browser replayed and verified
 * it (specs/ygg1 §14.3), and the trust resets made here. Admins see the same list on the Members
 * page too. Names: this account, the admins (any member may list them) and processors by their
 * manifest entry; anyone else by a short ID. Below it, the project's audit log: every change to
 * the project, in the server's hash chain.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { defineMessages, FormattedMessage } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AuditLog } from "../projects/AuditLog.tsx";
import { projectKeysQuery, projectQuery } from "../projects/data.ts";
import { KeyHistory } from "../projects/KeyHistory.tsx";
import { KeyNotice } from "../projects/KeyNotice.tsx";
import { adminsQuery } from "../projects/trust.ts";

const route = getRouteApi("/app/keys/projects/$projectId/key-changes");

const messages = defineMessages({
  back: { id: "keyChanges.back", defaultMessage: "Back to the project" },
  title: { id: "keyChanges.title", defaultMessage: "Key changes" },
  intro: {
    id: "keyChanges.intro",
    defaultMessage:
      "Every change to who holds this project's key, from its signed history as this browser verified it: who joined, whose keys changed, who left, key rotations and processors. Each names the admin who signed it.",
  },
  audit: { id: "keyChanges.audit", defaultMessage: "Audit log" },
  auditIntro: {
    id: "keyChanges.auditIntro",
    defaultMessage:
      "Every change to the project, newest first, in a hash chain the server cannot rewrite unnoticed.",
  },
});

export function KeyChangesPage() {
  usePageGuide(TOURS["key-changes"]);
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  const keys = useQuery(projectKeysQuery(projectId));
  const admins = useQuery(adminsQuery(projectId));
  const me = useQuery(meQuery);
  const names = new Map<string, string>();
  const log = keys.data?.log;
  if (log && !log.alert) for (const p of log.processors) names.set(p.id, p.entryId);
  for (const admin of admins.data ?? []) names.set(admin.keys.userId, admin.email);
  if (me.data) names.set(me.data.id, me.data.email);
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <div className="flex flex-col gap-1" data-guide="key-changes-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
          {project.data && <span className="text-fg-muted"> · {project.data.title}</span>}
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      <KeyNotice projectId={projectId} keys={keys.data} />
      <section data-guide="key-changes-list">
        <KeyHistory projectId={projectId} names={names} />
      </section>
      <section className="flex flex-col gap-2 border-t border-line pt-4" data-guide="audit-log">
        <h2 className="text-lg font-semibold">
          <FormattedMessage {...messages.audit} />
        </h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.auditIntro} />
        </p>
        <AuditLog
          projectId={projectId}
          canReadMembers={!!project.data?.membership?.permissions.includes("usage.read")}
        />
      </section>
    </div>
  );
}
