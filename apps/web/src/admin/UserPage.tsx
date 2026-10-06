/**
 * One account (spec §13 users): status, keys, memberships, passkeys and sign-in history, with
 * suspension, reinstatement and the identity reset for key recovery (spec §8).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
  Badge,
  Button,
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
import { ArrowLeft, Ban, KeyRound, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { ApiError, type Schemas } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { RoleName, StatusBadge } from "../projects/ProjectBadges.tsx";
import { toasts } from "../toasts.ts";
import {
  type AdminUserDetail,
  adminUserQuery,
  resetIdentity,
  setUserStatus,
  type UserStatus,
} from "./data.ts";
import { formatWhen } from "./format.ts";
import { ActionDialog, Failure, Footer } from "./ProjectActions.tsx";
import { KeysText, SuperadminBadge, UserStatusBadge } from "./UsersPage.tsx";

const route = getRouteApi("/app/admin/users/$userId");

type MembershipState = Schemas["MembershipState"];

const messages = defineMessages({
  back: { id: "admin.user.back", defaultMessage: "Users" },
  loading: { id: "admin.user.loading", defaultMessage: "Loading the account…" },
  notFound: { id: "admin.user.notFound", defaultMessage: "No such account." },
  created: { id: "admin.user.created", defaultMessage: "Account created" },
  lastSignIn: { id: "admin.user.lastSignIn", defaultMessage: "Last sign-in" },
  keys: { id: "admin.user.keys", defaultMessage: "Identity keys" },
  keysUpdated: { id: "admin.user.keysUpdated", defaultMessage: "Keys last changed" },
  never: { id: "admin.user.never", defaultMessage: "Never" },
  facts: { id: "admin.user.facts", defaultMessage: "Account facts" },
  own: {
    id: "admin.user.own",
    defaultMessage:
      "This is your account. Another superadmin changes its status or identity, or ygg-admin on the server.",
  },
  sections: { id: "admin.user.sections", defaultMessage: "Account sections" },
  memberships: { id: "admin.user.memberships", defaultMessage: "Projects" },
  passkeys: { id: "admin.user.passkeys", defaultMessage: "Passkeys" },
  sessions: { id: "admin.user.sessions", defaultMessage: "Sign-in history" },
  sessionsHelp: {
    id: "admin.user.sessionsHelp",
    defaultMessage: "Open sessions and those that ended in the last 30 days, newest first.",
  },
  project: { id: "admin.user.project", defaultMessage: "Project" },
  role: { id: "admin.user.role", defaultMessage: "Role" },
  membership: { id: "admin.user.membership", defaultMessage: "Membership" },
  projectStatus: { id: "admin.user.projectStatus", defaultMessage: "Project status" },
  noMemberships: { id: "admin.user.noMemberships", defaultMessage: "No projects." },
  name: { id: "admin.user.name", defaultMessage: "Name" },
  unnamed: { id: "admin.user.unnamed", defaultMessage: "Unnamed" },
  unlocks: { id: "admin.user.unlocks", defaultMessage: "Unlocks keys" },
  backedUp: { id: "admin.user.backedUp", defaultMessage: "Synced" },
  added: { id: "admin.user.added", defaultMessage: "Added" },
  lastUsed: { id: "admin.user.lastUsed", defaultMessage: "Last used" },
  yes: { id: "admin.user.yes", defaultMessage: "Yes" },
  no: { id: "admin.user.no", defaultMessage: "No" },
  noPasskeys: { id: "admin.user.noPasskeys", defaultMessage: "No passkeys." },
  signedIn: { id: "admin.user.signedIn", defaultMessage: "Signed in" },
  method: { id: "admin.user.method", defaultMessage: "Method" },
  methodOtp: { id: "admin.user.methodOtp", defaultMessage: "Email code" },
  methodPasskey: { id: "admin.user.methodPasskey", defaultMessage: "Passkey" },
  lastSeen: { id: "admin.user.lastSeen", defaultMessage: "Last seen" },
  network: { id: "admin.user.network", defaultMessage: "Network" },
  browser: { id: "admin.user.browser", defaultMessage: "Browser" },
  state: { id: "admin.user.state", defaultMessage: "State" },
  sessionActive: { id: "admin.user.sessionActive", defaultMessage: "Active" },
  sessionEnded: { id: "admin.user.sessionEnded", defaultMessage: "Ended" },
  sessionRevoked: { id: "admin.user.sessionRevoked", defaultMessage: "Revoked" },
  unknown: { id: "admin.user.unknown", defaultMessage: "Unknown" },
  noSessions: { id: "admin.user.noSessions", defaultMessage: "No sign-ins in the last 30 days." },
  // Actions.
  suspend: { id: "admin.user.suspend", defaultMessage: "Suspend" },
  suspendTitle: { id: "admin.user.suspendTitle", defaultMessage: "Suspend this account?" },
  suspendText: {
    id: "admin.user.suspendText",
    defaultMessage:
      "The person can no longer sign in or use the API, and every session of the account ends now. Their memberships and keys stay; reinstating lets them sign in again.",
  },
  suspendConfirm: { id: "admin.user.suspendConfirm", defaultMessage: "Suspend account" },
  suspended: { id: "admin.user.suspended", defaultMessage: "Account suspended." },
  reinstate: { id: "admin.user.reinstate", defaultMessage: "Reinstate" },
  reinstateTitle: { id: "admin.user.reinstateTitle", defaultMessage: "Reinstate this account?" },
  reinstateText: {
    id: "admin.user.reinstateText",
    defaultMessage:
      "The person can sign in again. Their sessions ended at the suspension, so they sign in anew.",
  },
  reinstateConfirm: { id: "admin.user.reinstateConfirm", defaultMessage: "Reinstate account" },
  reinstated: { id: "admin.user.reinstated", defaultMessage: "Account reinstated." },
  reset: { id: "admin.user.reset", defaultMessage: "Reset identity" },
  resetTitle: { id: "admin.user.resetTitle", defaultMessage: "Reset this account's identity?" },
  resetWhen: {
    id: "admin.user.resetWhen",
    defaultMessage:
      "Use this only for someone who lost every way to unlock their keys (passkeys, trusted devices and recovery code), after verifying who they are outside this app.",
  },
  resetKeys: {
    id: "admin.user.resetKeys",
    defaultMessage:
      "Their identity keys and key slots are deleted. Nothing they could read is decrypted or removed: it stays encrypted until it is shared with them again.",
  },
  resetSetup: {
    id: "admin.user.resetSetup",
    defaultMessage:
      "At their next sign-in they set up new keys and write down a new recovery code.",
  },
  resetSessions: {
    id: "admin.user.resetSessions",
    defaultMessage:
      "Every session of the account ends, so whoever held one must sign in again. Their passkeys keep working for sign-in.",
  },
  resetConfirm: { id: "admin.user.resetConfirm", defaultMessage: "Reset identity" },
  resetDone: {
    id: "admin.user.resetDone",
    defaultMessage: "Identity reset. The project admins re-share the keys once new keys exist.",
  },
  noKeysToReset: {
    id: "admin.user.noKeysToReset",
    defaultMessage: "The account has no identity keys to reset.",
  },
});

const resetReshare = defineMessage<{ count: number }>({
  id: "admin.user.resetReshare",
  defaultMessage:
    "{count, plural, =0 {They are an active member of no project, so nothing needs re-sharing.} one {Their membership of # project then waits for the key: an admin of it compares safety codes with them and re-shares the project key.} other {Their memberships of # projects then wait for the key: an admin of each compares safety codes with them and re-shares the project key.}}",
});

const membershipStates = defineMessages({
  invited: { id: "admin.user.membership.invited", defaultMessage: "Invited" },
  awaiting_key: { id: "admin.user.membership.awaitingKey", defaultMessage: "Waiting for the key" },
  active: { id: "admin.user.membership.active", defaultMessage: "Active" },
  removed: { id: "admin.user.membership.removed", defaultMessage: "Removed" },
}) satisfies Record<MembershipState, MessageDescriptor>;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-control border border-line bg-surface p-3">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function StatusDialog({
  user,
  to,
  close,
}: {
  user: AdminUserDetail;
  to: UserStatus;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const suspend = to === "suspended";
  const change = useMutation({
    mutationFn: () => setUserStatus(queryClient, user.id, to),
    onSuccess: () => {
      toasts.add(
        {
          title: intl.formatMessage(suspend ? messages.suspended : messages.reinstated),
          tone: "ok",
        },
        { timeout: 5000 },
      );
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(suspend ? messages.suspendTitle : messages.reinstateTitle)}
      isOpen
      close={close}
      guide="console-user-status-dialog"
      alert={suspend}
    >
      <p className="text-sm">
        <FormattedMessage {...(suspend ? messages.suspendText : messages.reinstateText)} />
      </p>
      <Failure error={change.error} />
      <Footer close={close}>
        <Button
          variant={suspend ? "danger" : "primary"}
          onPress={() => change.mutate()}
          isPending={change.isPending}
        >
          <FormattedMessage {...(suspend ? messages.suspendConfirm : messages.reinstateConfirm)} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

function ResetDialog({ user, close }: { user: AdminUserDetail; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const activeProjects = user.memberships.filter((m) => m.state === "active").length;
  const reset = useMutation({
    mutationFn: () => resetIdentity(queryClient, user.id),
    onSuccess: () => {
      toasts.add({ title: intl.formatMessage(messages.resetDone), tone: "ok" }, { timeout: 8000 });
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(messages.resetTitle)}
      isOpen
      close={close}
      guide="console-reset-dialog"
      alert
      className="max-h-[90dvh] overflow-y-auto"
    >
      <p className="text-sm">
        <FormattedMessage {...messages.resetWhen} />
      </p>
      <ul className="flex list-disc flex-col gap-1.5 ps-5 text-sm">
        <li>
          <FormattedMessage {...messages.resetKeys} />
        </li>
        <li>
          <FormattedMessage {...messages.resetSetup} />
        </li>
        <li data-guide="console-reset-reshare">
          <FormattedMessage {...resetReshare} values={{ count: activeProjects }} />
        </li>
        <li>
          <FormattedMessage {...messages.resetSessions} />
        </li>
      </ul>
      <Failure error={reset.error} />
      <Footer close={close}>
        <Button variant="danger" onPress={() => reset.mutate()} isPending={reset.isPending}>
          <KeyRound aria-hidden />
          <FormattedMessage {...messages.resetConfirm} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

function UserActions({ user }: { user: AdminUserDetail }) {
  const [open, setOpen] = useState<"status" | "reset" | null>(null);
  const close = () => setOpen(null);
  const active = user.status === "active";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2" data-guide="console-user-actions">
        <Button
          variant={active ? "danger" : "primary"}
          onPress={() => setOpen("status")}
          data-guide={active ? "console-user-suspend" : "console-user-reinstate"}
        >
          {active ? <Ban aria-hidden /> : <Play aria-hidden />}
          <FormattedMessage {...(active ? messages.suspend : messages.reinstate)} />
        </Button>
        <Button
          onPress={() => setOpen("reset")}
          isDisabled={!user.hasKeys}
          data-guide="console-user-reset"
        >
          <KeyRound aria-hidden />
          <FormattedMessage {...messages.reset} />
        </Button>
      </div>
      {!user.hasKeys && (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.noKeysToReset} />
        </p>
      )}
      {open === "status" && (
        <StatusDialog user={user} to={active ? "suspended" : "active"} close={close} />
      )}
      {open === "reset" && <ResetDialog user={user} close={close} />}
    </div>
  );
}

function Memberships({ user }: { user: AdminUserDetail }) {
  const intl = useIntl();
  return (
    <div className="overflow-x-auto">
      <Table
        aria-label={intl.formatMessage(messages.memberships)}
        data-guide="console-user-projects"
      >
        <TableHeader>
          <Column isRowHeader>{intl.formatMessage(messages.project)}</Column>
          <Column>{intl.formatMessage(messages.role)}</Column>
          <Column>{intl.formatMessage(messages.membership)}</Column>
          <Column>{intl.formatMessage(messages.projectStatus)}</Column>
        </TableHeader>
        <TableBody
          items={user.memberships.map((m) => ({ ...m, id: m.projectId }))}
          renderEmptyState={() => intl.formatMessage(messages.noMemberships)}
        >
          {(membership) => (
            <Row id={membership.projectId} data-guide="console-user-project">
              <Cell>
                <div className="flex flex-col">
                  <Link
                    to="/admin/projects/$projectId"
                    params={{ projectId: membership.projectId }}
                    className="self-start rounded-control font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                  >
                    {membership.title}
                  </Link>
                  <span className="font-mono text-xs text-fg-muted">{membership.slug}</span>
                </div>
              </Cell>
              <Cell>
                <RoleName role={membership.role} />
              </Cell>
              <Cell>
                <Badge tone={membership.state === "awaiting_key" ? "warn" : "neutral"}>
                  <FormattedMessage {...membershipStates[membership.state]} />
                </Badge>
              </Cell>
              <Cell>
                <StatusBadge status={membership.projectStatus} />
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function Passkeys({ user }: { user: AdminUserDetail }) {
  const intl = useIntl();
  const never = intl.formatMessage(messages.never);
  const yesNo = (value: boolean) => intl.formatMessage(value ? messages.yes : messages.no);
  return (
    <div className="overflow-x-auto">
      <Table aria-label={intl.formatMessage(messages.passkeys)} data-guide="console-user-passkeys">
        <TableHeader>
          <Column isRowHeader>{intl.formatMessage(messages.name)}</Column>
          <Column>{intl.formatMessage(messages.unlocks)}</Column>
          <Column>{intl.formatMessage(messages.backedUp)}</Column>
          <Column>{intl.formatMessage(messages.added)}</Column>
          <Column>{intl.formatMessage(messages.lastUsed)}</Column>
        </TableHeader>
        <TableBody
          items={user.passkeys}
          renderEmptyState={() => intl.formatMessage(messages.noPasskeys)}
        >
          {(passkey) => (
            <Row id={passkey.id}>
              <Cell>{passkey.name ?? intl.formatMessage(messages.unnamed)}</Cell>
              <Cell>{yesNo(passkey.prf)}</Cell>
              <Cell>{yesNo(passkey.backedUp)}</Cell>
              <Cell className="whitespace-nowrap">
                {formatWhen(intl, passkey.createdAt, never)}
              </Cell>
              <Cell className="whitespace-nowrap">
                {formatWhen(intl, passkey.lastUsedAt, never)}
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function Sessions({ user }: { user: AdminUserDetail }) {
  const intl = useIntl();
  const never = intl.formatMessage(messages.never);
  const unknown = intl.formatMessage(messages.unknown);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.sessionsHelp} />
      </p>
      <div className="overflow-x-auto">
        <Table
          aria-label={intl.formatMessage(messages.sessions)}
          data-guide="console-user-sessions"
        >
          <TableHeader>
            <Column isRowHeader>{intl.formatMessage(messages.signedIn)}</Column>
            <Column>{intl.formatMessage(messages.method)}</Column>
            <Column>{intl.formatMessage(messages.lastSeen)}</Column>
            <Column>{intl.formatMessage(messages.network)}</Column>
            <Column>{intl.formatMessage(messages.browser)}</Column>
            <Column>{intl.formatMessage(messages.state)}</Column>
          </TableHeader>
          <TableBody
            items={user.sessions}
            renderEmptyState={() => intl.formatMessage(messages.noSessions)}
          >
            {(session) => (
              <Row id={session.id} data-guide="console-user-session">
                <Cell className="whitespace-nowrap">
                  {formatWhen(intl, session.createdAt, never)}
                </Cell>
                <Cell>
                  {intl.formatMessage(
                    session.method === "passkey" ? messages.methodPasskey : messages.methodOtp,
                  )}
                </Cell>
                <Cell className="whitespace-nowrap">
                  {formatWhen(intl, session.lastSeenAt, never)}
                </Cell>
                <Cell className="font-mono text-xs whitespace-nowrap">
                  {session.ipPrefix ?? unknown}
                </Cell>
                <Cell>
                  <span className="line-clamp-2 max-w-80 text-xs" title={session.userAgent ?? ""}>
                    {session.userAgent ?? unknown}
                  </span>
                </Cell>
                <Cell>
                  {session.active ? (
                    <Badge tone="ok">
                      <FormattedMessage {...messages.sessionActive} />
                    </Badge>
                  ) : (
                    <Badge>
                      <FormattedMessage
                        {...(session.revokedAt ? messages.sessionRevoked : messages.sessionEnded)}
                      />
                    </Badge>
                  )}
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export function AdminUserPage() {
  usePageGuide(TOURS["console.user"]);
  const intl = useIntl();
  const { userId } = route.useParams();
  const detail = useQuery(adminUserQuery(userId));
  const me = useQuery(meQuery);
  const back = (
    <Link
      to="/admin/users"
      className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
    >
      <ArrowLeft aria-hidden className="size-4" />
      <FormattedMessage {...messages.back} />
    </Link>
  );
  if (detail.isError) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <p role="alert" className="text-sm text-error-fg">
          {detail.error instanceof ApiError && detail.error.status === 404 ? (
            <FormattedMessage {...messages.notFound} />
          ) : (
            errorMessage(intl, detail.error)
          )}
        </p>
      </div>
    );
  }
  const user = detail.data;
  if (!user) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  const never = intl.formatMessage(messages.never);
  const own = me.data?.id === user.id;
  return (
    <div className="flex flex-col gap-4" data-guide="console-user">
      {back}
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold break-all">{user.email}</h2>
        <UserStatusBadge status={user.status} />
        {user.isSuperadmin && <SuperadminBadge />}
      </header>
      <dl
        aria-label={intl.formatMessage(messages.facts)}
        className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-2"
        data-guide="console-user-facts"
      >
        <Fact label={intl.formatMessage(messages.created)}>
          {formatWhen(intl, user.createdAt, never)}
        </Fact>
        <Fact label={intl.formatMessage(messages.lastSignIn)}>
          {formatWhen(intl, user.lastSignInAt, never)}
        </Fact>
        <Fact label={intl.formatMessage(messages.keys)}>
          <span data-guide="console-user-keys">
            <KeysText user={user} />
          </span>
        </Fact>
        <Fact label={intl.formatMessage(messages.keysUpdated)}>
          {formatWhen(intl, user.keysUpdatedAt, never)}
        </Fact>
      </dl>
      {own ? (
        <p className="text-sm text-fg-muted" data-guide="console-user-own">
          <FormattedMessage {...messages.own} />
        </p>
      ) : (
        <UserActions user={user} />
      )}
      <Tabs>
        <TabList aria-label={intl.formatMessage(messages.sections)}>
          <Tab id="projects" data-guide="console-user-tab-projects">
            <FormattedMessage {...messages.memberships} />
          </Tab>
          <Tab id="passkeys" data-guide="console-user-tab-passkeys">
            <FormattedMessage {...messages.passkeys} />
          </Tab>
          <Tab id="sessions" data-guide="console-user-tab-sessions">
            <FormattedMessage {...messages.sessions} />
          </Tab>
        </TabList>
        <TabPanel id="projects">
          <Memberships user={user} />
        </TabPanel>
        <TabPanel id="passkeys">
          <Passkeys user={user} />
        </TabPanel>
        <TabPanel id="sessions">
          <Sessions user={user} />
        </TabPanel>
      </Tabs>
    </div>
  );
}
