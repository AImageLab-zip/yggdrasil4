/**
 * The key changes this browser replayed from a project's signed log, each with the admin who
 * signed it (specs/ygg1 §14.3), and the trust resets made here. Names come from the members list
 * (the server's word); what changed and who signed come from the verified records.
 */
import { useQuery } from "@tanstack/react-query";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import type { KeyChange } from "../crypto/service.ts";
import { errorMessage } from "../errors.ts";
import { formatDateTime } from "../i18n/DateTime.tsx";
import { alertMessages } from "./KeyNotice.tsx";
import { roleMessages } from "./ProjectBadges.tsx";
import { keyHistoryQuery } from "./trust.ts";

const kindMessages: Record<KeyChange["kind"], MessageDescriptor> = {
  founded: defineMessage<{ subject: string }>({
    id: "keyHistory.founded",
    defaultMessage: "{subject} started the project as admin",
  }),
  admitted: defineMessage<{ subject: string; role: string; keys: string }>({
    id: "keyHistory.admitted",
    defaultMessage: "{subject} joined as {role} with keys {keys}",
  }),
  "key-changed": defineMessage<{ subject: string; keys: string }>({
    id: "keyHistory.keyChanged",
    defaultMessage: "{subject}'s keys changed to {keys}",
  }),
  "role-changed": defineMessage<{ subject: string; role: string }>({
    id: "keyHistory.roleChanged",
    defaultMessage: "{subject} became {role}",
  }),
  removed: defineMessage<{ subject: string }>({
    id: "keyHistory.removed",
    defaultMessage: "{subject} was removed",
  }),
  "invitation-revoked": defineMessage({
    id: "keyHistory.invitationRevoked",
    defaultMessage: "An invitation was revoked",
  }),
  epoch: defineMessage<{ epoch: number }>({
    id: "keyHistory.epoch",
    defaultMessage: "Key version {epoch}",
  }),
  "processor-registered": defineMessage<{ subject: string; keys: string }>({
    id: "keyHistory.processorRegistered",
    defaultMessage: "Processor {subject} registered ({keys})",
  }),
  "processor-removed": defineMessage<{ subject: string }>({
    id: "keyHistory.processorRemoved",
    defaultMessage: "Processor {subject} was removed",
  }),
  opened: defineMessage<{ keys: string }>({
    id: "keyHistory.opened",
    defaultMessage: "Project made open: the server holds its key ({keys})",
  }),
  "server-signer": defineMessage<{ keys: string }>({
    id: "keyHistory.serverSigner",
    defaultMessage: "Server may admit invitees ({keys})",
  }),
};

const messages = defineMessages({
  none: { id: "keyHistory.none", defaultMessage: "No key changes recorded." },
  loading: { id: "keyHistory.loading", defaultMessage: "Reading the history…" },
});

const signedMessage = defineMessage<{ seq: number; signer: string }>({
  id: "keyHistory.signed",
  defaultMessage: "Record {seq}, signed by {signer}",
});

const serverSignedMessage = defineMessage<{ seq: number }>({
  id: "keyHistory.serverSigned",
  defaultMessage: "Record {seq}, server-signed",
});

const loggedMessage = defineMessage<{ date: string }>({
  id: "keyHistory.logged",
  defaultMessage: "logged {date}",
});

const resetMessage = defineMessage<{ date: string; admin: string; head: number }>({
  id: "keyHistory.reset",
  defaultMessage: "{date}: trust reset with {admin}, record {head}.",
});

const resetCauseMessage = defineMessage<{ alert: string }>({
  id: "keyHistory.resetCause",
  defaultMessage: "Cleared alert: {alert}",
});

/** The first 64 bits of a key fingerprint, in groups of four. */
function shortKeys(keys: string | undefined): string {
  return (keys ?? "").slice(0, 16).replace(/(.{4})(?!$)/g, "$1 ");
}

/** A user's or processor's name: the email or entry the caller knows, else the ID's start. */
/**
 * A short form of a UUID for technical views: its last 8 hex digits. UUIDv7s start with their
 * creation time, so accounts made in the same minute share their first 8 digits.
 */
export function shortId(id: string): string {
  return id.replaceAll("-", "").slice(-8);
}

function nameOf(names: ReadonlyMap<string, string>, id: string | null): string {
  if (!id) return "";
  return names.get(id) ?? shortId(id);
}

/**
 * The project's key changes, oldest first; with `subjectId`, only the changes about that member
 * or processor. `names` maps user and processor IDs to what the page shows for them.
 */
export function KeyHistory({
  projectId,
  names,
  subjectId,
  showResets = true,
}: {
  projectId: string;
  names: ReadonlyMap<string, string>;
  subjectId?: string;
  showResets?: boolean;
}) {
  const intl = useIntl();
  const history = useQuery(keyHistoryQuery(projectId));
  const roleName = (role: string) =>
    role in roleMessages
      ? intl.formatMessage(roleMessages[role as keyof typeof roleMessages])
      : role;
  const name = (id: string | null) => nameOf(names, id);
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
  const changes = history.data.changes.filter(
    (change) => subjectId === undefined || change.subjectId === subjectId,
  );
  return (
    <div className="flex flex-col gap-2">
      {changes.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.none} />
        </p>
      ) : (
        <ol className="flex flex-col gap-1.5" data-guide="key-history">
          {changes.map((change) => (
            <li
              key={change.seq}
              className="flex flex-col rounded-control border border-line px-3 py-2 text-sm"
              data-guide="key-change"
              data-kind={change.kind}
            >
              <span>
                <FormattedMessage
                  {...kindMessages[change.kind]}
                  values={{
                    subject: name(change.subjectId),
                    role: change.role ? roleName(change.role) : "",
                    keys: shortKeys(change.keys),
                    epoch: change.epoch ?? 0,
                  }}
                />
              </span>
              <span className="text-xs text-fg-muted" data-guide="key-change-signer">
                {change.byServer ? (
                  <FormattedMessage {...serverSignedMessage} values={{ seq: change.seq }} />
                ) : (
                  <FormattedMessage
                    {...signedMessage}
                    values={{ seq: change.seq, signer: name(change.signer) }}
                  />
                )}
                {change.loggedAt && (
                  <>
                    {", "}
                    <FormattedMessage
                      {...loggedMessage}
                      values={{
                        date: formatDateTime(intl, change.loggedAt),
                      }}
                    />
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {showResets && <TrustResets projectId={projectId} names={names} />}
    </div>
  );
}

/** The trust resets made in this browser, if any. */
export function TrustResets({
  projectId,
  names,
}: {
  projectId: string;
  names: ReadonlyMap<string, string>;
}) {
  const intl = useIntl();
  const history = useQuery(keyHistoryQuery(projectId));
  const resets = history.data?.resets ?? [];
  if (resets.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5" data-guide="trust-resets">
      {resets.map((reset) => (
        <li key={reset.at} className="flex flex-col text-sm">
          <span>
            <FormattedMessage
              {...resetMessage}
              values={{
                date: formatDateTime(intl, reset.at),
                admin: reset.adminEmail ?? nameOf(names, reset.adminId),
                head: reset.head,
              }}
            />
          </span>
          <span className="text-xs text-fg-muted">
            <FormattedMessage
              {...resetCauseMessage}
              values={{ alert: intl.formatMessage(alertMessages[reset.alert]) }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}
