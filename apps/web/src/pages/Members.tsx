import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Cell,
  Checkbox,
  CheckboxGroup,
  Column,
  Dialog,
  IconButton,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  Row,
  Select,
  SelectItem,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import {
  ArrowLeft,
  Ellipsis,
  History,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  UserMinus,
  UserPlus,
  UserRoundCog,
} from "lucide-react";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Form } from "react-aria-components";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { TaskAssignments } from "../annotate/Assignments.tsx";
import { ApiError } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import type { KeyReview } from "../crypto/service.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import {
  type Project,
  type ProjectKeys,
  projectKeysQuery,
  projectQuery,
  sitesQuery,
} from "../projects/data.ts";
import { dismissJoinRequest, joinRequestsQuery } from "../projects/demo.tsx";
import { KeyHistory } from "../projects/KeyHistory.tsx";
import { KeyNotice } from "../projects/KeyNotice.tsx";
import {
  admit,
  autoAdmitQuery,
  candidateOf,
  changeRole,
  invite,
  keyReviewQuery,
  type Member,
  type MemberFlags,
  membersQuery,
  NO_FLAGS,
  ROLES,
  refreshMembers,
  remove,
  rotateKey,
  updateAccess,
} from "../projects/members.ts";
import { RoleName, roleMessages, StatusBadge } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { toasts } from "../toasts.ts";

const route = getRouteApi("/app/keys/projects/$projectId/members");

const messages = defineMessages({
  back: { id: "members.back", defaultMessage: "Project" },
  title: { id: "members.title", defaultMessage: "Members" },
  intro: {
    id: "members.intro",
    defaultMessage:
      "Invitations, roles and removals are records your app signs. Flags and sites are enforced by the server alone.",
  },
  notAdmin: {
    id: "members.notAdmin",
    defaultMessage: "Only the project's admins manage its members.",
  },
  loading: { id: "members.loading", defaultMessage: "Loading members…" },
  invite: { id: "members.invite", defaultMessage: "Invite" },
  joinTitle: { id: "members.join.title", defaultMessage: "Requests to join" },
  joinText: {
    id: "members.join.text",
    defaultMessage:
      "People with a demo account who viewed this demo project and asked to join. Invite them as any member, or dismiss the request.",
  },
  joinPerson: { id: "members.join.person", defaultMessage: "Person" },
  joinAsked: { id: "members.join.asked", defaultMessage: "Asked" },
  joinNone: { id: "members.join.none", defaultMessage: "No requests to join." },
  joinNoProfile: { id: "members.join.noProfile", defaultMessage: "No profile yet" },
  joinDismiss: { id: "members.join.dismiss", defaultMessage: "Dismiss" },
  tableLabel: { id: "members.tableLabel", defaultMessage: "Project members" },
  email: { id: "members.email", defaultMessage: "Email" },
  role: { id: "members.role", defaultMessage: "Role" },
  state: { id: "members.state", defaultMessage: "State" },
  access: { id: "members.access", defaultMessage: "Access" },
  actions: { id: "members.actions", defaultMessage: "Actions" },
  you: { id: "members.you", defaultMessage: "(you)" },
  noMembers: { id: "members.noMembers", defaultMessage: "No members." },
  allSites: { id: "members.allSites", defaultMessage: "All sites" },
  stateActive: { id: "members.state.active", defaultMessage: "Active" },
  stateInvited: { id: "members.state.invited", defaultMessage: "Invited" },
  stateInvitedText: {
    id: "members.state.invitedText",
    defaultMessage: "Has not set up keys yet.",
  },
  stateNoKeys: {
    id: "members.state.noKeys",
    defaultMessage: "Keys were reset; waiting for new ones.",
  },
  stateSharing: { id: "members.state.sharing", defaultMessage: "Sharing the key…" },
  stateConfirm: { id: "members.state.confirm", defaultMessage: "Needs confirmation" },
  stateUnknown: {
    id: "members.state.unknown",
    defaultMessage: "Not in the signed history: nothing can be shared.",
  },
  confirmKey: { id: "members.confirmKey", defaultMessage: "Confirm key" },
  openMember: {
    id: "members.openMember",
    defaultMessage: "This project is open: they get in as soon as they have set up their keys.",
  },
  openAdmin: {
    id: "members.openAdmin",
    defaultMessage:
      "An admin waits until an admin's app shares the key, even in an open project. Invite them as annotator and make them admin later to let them in at once.",
  },
  showSafetyCode: { id: "members.showSafetyCode", defaultMessage: "Safety code" },
  showHistory: { id: "members.showHistory", defaultMessage: "Key history" },
  codeTitle: { id: "members.codeTitle", defaultMessage: "Safety code" },
  historyTitle: { id: "members.historyTitle", defaultMessage: "Key history" },
  changesTitle: { id: "members.changesTitle", defaultMessage: "Key changes" },
  changesText: {
    id: "members.changesText",
    defaultMessage:
      "Every key change this browser verified in the project's signed history, with the admin who signed it.",
  },
  close: { id: "members.close", defaultMessage: "Close" },
  changeRole: { id: "members.changeRole", defaultMessage: "Change role" },
  editAccess: { id: "members.editAccess", defaultMessage: "Edit flags and site" },
  removeMember: { id: "members.removeMember", defaultMessage: "Remove" },
  revokeInvitation: { id: "members.revokeInvitation", defaultMessage: "Revoke invitation" },
  cancel: { id: "members.cancel", defaultMessage: "Cancel" },
  done: { id: "members.done", defaultMessage: "Done" },
  undo: { id: "members.undo", defaultMessage: "Undo" },
  applyText: {
    id: "members.applyText",
    defaultMessage: "Changes apply as you make them.",
  },
  inviteTitle: { id: "members.inviteTitle", defaultMessage: "Invite a member" },
  inviteText: {
    id: "members.inviteText",
    defaultMessage:
      "The invitee gets an email, signs in and sets up keys. An admin's app then shares the project key with them.",
  },
  sendInvitation: { id: "members.sendInvitation", defaultMessage: "Send invitation" },
  flags: { id: "members.flags", defaultMessage: "Flags" },
  site: { id: "members.site", defaultMessage: "Site" },
  siteDescription: {
    id: "members.siteDescription",
    defaultMessage: "A member scoped to a site sees and uploads only that site's patients.",
  },
  roleTitle: { id: "members.roleTitle", defaultMessage: "Change role" },
  accessTitle: { id: "members.accessTitle", defaultMessage: "Flags and site" },
  removeTitle: { id: "members.removeTitle", defaultMessage: "Remove member" },
  revokeTitle: { id: "members.revokeTitle", defaultMessage: "Revoke invitation" },
  confirmTitle: { id: "members.confirmTitle", defaultMessage: "Confirm a key" },
  safetyCode: { id: "members.safetyCode", defaultMessage: "Safety code" },
  shareKey: { id: "members.shareKey", defaultMessage: "The codes match: share the key" },
  notKeyed: {
    id: "members.notKeyed",
    defaultMessage:
      "The project has no key yet. Invitations wait until it is set up; then invitees get the key.",
  },
  invited: { id: "members.invited", defaultMessage: "Invitation sent" },
  saved: { id: "members.saved", defaultMessage: "Saved" },
  roleSaved: { id: "members.roleSaved", defaultMessage: "Role changed" },
  promote: { id: "members.promote", defaultMessage: "Make admin" },
  demote: { id: "members.demote", defaultMessage: "Remove admin role" },
  removed: { id: "members.removed", defaultMessage: "Removed; the project key was rotated" },
  removedOpen: { id: "members.removedOpen", defaultMessage: "Removed" },
  revoked: { id: "members.revoked", defaultMessage: "Invitation revoked" },
  keyShared: { id: "members.keyShared", defaultMessage: "Project key shared" },
  rotateTitle: { id: "members.rotateTitle", defaultMessage: "Rotate the project key" },
  rotate: { id: "members.rotate", defaultMessage: "Rotate project key" },
  notNow: { id: "members.notNow", defaultMessage: "Not now" },
  keyRotated: { id: "members.keyRotated", defaultMessage: "Project key rotated" },
});

const flagMessages = defineMessages({
  canUpload: { id: "members.flag.canUpload", defaultMessage: "Can upload" },
  canRunProcessors: { id: "members.flag.canRunProcessors", defaultMessage: "Can run processors" },
}) satisfies Record<keyof MemberFlags, MessageDescriptor>;

const FLAGS = Object.keys(flagMessages) as (keyof MemberFlags)[];

type ConfirmReview = Extract<KeyReview, { kind: "confirm" }>;

const waitingMessage = defineMessage<{ count: number; emails: string }>({
  id: "members.waiting",
  defaultMessage:
    "{count, plural, one {{emails} is} other {{emails} are}} waiting for the project key, which only an admin's app can share. Your app shares it by itself when the keys are new to it; changed keys show Confirm key below: compare the safety code with them first.",
});

const codeTextMessage = defineMessage<{ email: string }>({
  id: "members.codeText",
  defaultMessage:
    "The code of your keys, {email}'s keys and the first record of this project's signed history, as your browser verified it. Read it to {email} by phone or in person, for instance when their browser asks them to compare one before resetting its trust in this project.",
});

const historyTextMessage = defineMessage<{ email: string }>({
  id: "members.historyText",
  defaultMessage: "Key changes of {email} in this project's signed history, with their signers.",
});

const reasonMessages: Record<ConfirmReview["reason"], MessageDescriptor> = {
  "key-change": defineMessage<{ email: string }>({
    id: "members.reason.keyChange",
    defaultMessage:
      "{email} has new keys, as after an identity reset. A server could also present keys of its own here.",
  }),
  "known-person": defineMessage<{ email: string }>({
    id: "members.reason.knownPerson",
    defaultMessage:
      "Your app has seen other keys for {email} before. Their keys may have been reset, or the server may present keys of its own.",
  }),
  "trust-unreadable": defineMessage<{ email: string }>({
    id: "members.reason.trustUnreadable",
    defaultMessage:
      "Your app's record of the keys it has seen cannot be read, so it cannot tell whether {email}'s keys are new. Share the key only if {email} confirms the code.",
  }),
  "keys-of-another": defineMessage<{ email: string }>({
    id: "members.reason.keysOfAnother",
    defaultMessage:
      "These keys belong to another account your app knows. Share the key only if {email} confirms the code.",
  }),
};

const rotateOfferMessage = defineMessage<{ email: string }>({
  id: "members.rotateOffer",
  defaultMessage:
    "{email}'s key is shared. Their old keys still open the project's current key, and so everything written under it until it is rotated. If the keys were reset because the old ones may be exposed, such as a lost or stolen device, rotate it now: every member gets the new key, the old keys do not.",
});

const compareMessage = defineMessage<{ email: string }>({
  id: "members.compare",
  defaultMessage:
    "Compare this code with {email} by phone or in person: their app shows it on their Projects page, next to the invitation. Share the key only if every digit matches.",
});

const twoAdminsMessage = defineMessage<{ holding: number }>({
  id: "members.twoAdmins",
  defaultMessage:
    "This end-to-end encrypted project becomes active when two admins hold its key; {holding, plural, =0 {none does} one {# does} other {# do}} now. Invite a second admin: their app gets the key once they set up keys and an admin's app opens.",
});

const removeMessage = defineMessage<{ email: string }>({
  id: "members.removeText",
  defaultMessage:
    "{email} loses access. Your app rotates the project key: the remaining members get the new key, {email} does not. Data they already decrypted stays with them.",
});

const removeOpenMessage = defineMessage<{ email: string }>({
  id: "members.removeOpenText",
  defaultMessage:
    "{email} loses access. The project key is not rotated: this project is open, so the server holds the key anyway. Data they already decrypted stays with them.",
});

const revokeMessage = defineMessage<{ email: string }>({
  id: "members.revokeText",
  defaultMessage: "{email} can no longer join with this invitation.",
});

const promoteMessage = defineMessage<{ email: string }>({
  id: "members.promoteText",
  defaultMessage:
    "{email} becomes an admin: they can manage members, keys, the manifest and processors. Your app signs this change in the project's history.",
});
const demoteMessage = defineMessage<{ email: string; role: string }>({
  id: "members.demoteText",
  defaultMessage:
    "{email} stops being an admin and becomes {role}. Your app signs this change in the project's history.",
});

const actionsLabel = defineMessage<{ email: string }>({
  id: "members.actionsLabel",
  defaultMessage: "Actions for {email}",
});

type DialogState =
  | {
      readonly kind: "role" | "access" | "remove" | "code" | "history";
      readonly member: Member;
    }
  | { readonly kind: "confirm"; readonly member: Member; readonly review: ConfirmReview }
  | null;

function useSites(projectId: string) {
  return useQuery(sitesQuery(projectId)).data ?? [];
}

function Failure({ error }: { error: unknown }) {
  const intl = useIntl();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {errorMessage(intl, error)}
    </p>
  );
}

function Actions({ onCancel, children }: { onCancel: () => void; children: ReactNode }) {
  return (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onPress={onCancel}>
        <FormattedMessage {...messages.cancel} />
      </Button>
      {children}
    </div>
  );
}

/** A modal dialog shown while `isOpen`; `close` dismisses it. */
function MemberDialog({
  title,
  isOpen,
  close,
  guide,
  alert,
  children,
}: {
  title: string;
  isOpen: boolean;
  close: () => void;
  guide: string;
  alert?: boolean;
  children: ReactNode;
}) {
  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && close()} data-guide={guide}>
      <Dialog title={title} role={alert ? "alertdialog" : "dialog"}>
        {children}
      </Dialog>
    </Modal>
  );
}

function FlagsField({
  value,
  onChange,
}: {
  value: MemberFlags;
  onChange: (flags: MemberFlags) => void;
}) {
  const intl = useIntl();
  return (
    <CheckboxGroup
      label={intl.formatMessage(messages.flags)}
      value={FLAGS.filter((flag) => value[flag])}
      onChange={(selected) =>
        onChange(Object.fromEntries(FLAGS.map((f) => [f, selected.includes(f)])) as MemberFlags)
      }
    >
      {FLAGS.map((flag) => (
        <Checkbox key={flag} value={flag}>
          <FormattedMessage {...flagMessages[flag]} />
        </Checkbox>
      ))}
    </CheckboxGroup>
  );
}

const ALL_SITES = "all";

function SiteField({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: string | null;
  onChange: (siteId: string | null) => void;
}) {
  const intl = useIntl();
  const sites = useSites(projectId);
  return (
    <Select
      label={intl.formatMessage(messages.site)}
      description={intl.formatMessage(messages.siteDescription)}
      value={value ?? ALL_SITES}
      onChange={(key) => onChange(key === ALL_SITES || key === null ? null : String(key))}
    >
      <SelectItem id={ALL_SITES}>{intl.formatMessage(messages.allSites)}</SelectItem>
      {sites.map((site) => (
        <SelectItem key={site.id} id={site.id}>
          {site.name}
        </SelectItem>
      ))}
    </Select>
  );
}

function RoleField({
  value,
  onChange,
  description,
}: {
  value: string;
  onChange: (role: string) => void;
  description?: string;
}) {
  const intl = useIntl();
  return (
    <Select
      label={intl.formatMessage(messages.role)}
      description={description}
      value={value}
      onChange={(key) => key !== null && onChange(String(key))}
      isRequired
    >
      {ROLES.map((role) => (
        <SelectItem key={role} id={role}>
          <RoleName role={role} />
        </SelectItem>
      ))}
    </Select>
  );
}

export function InviteDialog({
  projectId,
  initialEmail = "",
  guide = "members-invite",
  variant = "primary",
  open: projectOpen = false,
}: {
  projectId: string;
  /** An open project: the server admits annotators and viewers itself, never admins. */
  open?: boolean;
  /** The address to invite, when the dialog answers a request to join. */
  initialEmail?: string;
  guide?: string;
  variant?: "primary" | "secondary";
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [isOpen, setOpen] = useState(false);
  const [email, setEmail] = useState(initialEmail);
  const [role, setRole] = useState<string>("annotator");
  const [flags, setFlags] = useState<MemberFlags>(NO_FLAGS);
  const [siteId, setSiteId] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => invite(queryClient, projectId, { email, role, flags, siteId }),
    onSuccess: async () => {
      toasts.add({ title: intl.formatMessage(messages.invited), tone: "ok" }, { timeout: 5000 });
      setOpen(false);
      await Promise.all([
        refreshMembers(queryClient, projectId),
        // Inviting someone answers their request to join.
        queryClient.invalidateQueries({ queryKey: joinRequestsQuery(projectId).queryKey }),
      ]);
    },
  });
  const open = () => {
    setEmail(initialEmail);
    setRole("annotator");
    setFlags(NO_FLAGS);
    setSiteId(null);
    send.reset();
    setOpen(true);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };
  return (
    <>
      <Button variant={variant} onPress={open} data-guide={guide}>
        <UserPlus aria-hidden />
        <FormattedMessage {...messages.invite} />
      </Button>
      <MemberDialog
        title={intl.formatMessage(messages.inviteTitle)}
        isOpen={isOpen}
        close={() => setOpen(false)}
        guide="invite-dialog"
      >
        <Form onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.inviteText} />
          </p>
          <TextField
            label={intl.formatMessage(messages.email)}
            type="email"
            value={email}
            onChange={setEmail}
            isRequired
            autoFocus
          />
          <RoleField
            value={role}
            onChange={setRole}
            description={
              projectOpen
                ? intl.formatMessage(role === "admin" ? messages.openAdmin : messages.openMember)
                : undefined
            }
          />
          <FlagsField value={flags} onChange={setFlags} />
          <SiteField projectId={projectId} value={siteId} onChange={setSiteId} />
          <Failure error={send.error} />
          <Actions onCancel={() => setOpen(false)}>
            <Button type="submit" variant="primary" isPending={send.isPending}>
              <FormattedMessage {...messages.sendInvitation} />
            </Button>
          </Actions>
        </Form>
      </MemberDialog>
    </>
  );
}

/**
 * A member's role (a signed `role-change` record): a change among the other roles applies as it
 * is picked, with Undo; a promotion to or a demotion from admin is confirmed in place first, as
 * a signed status change rather than a save (architecture §10).
 */
function RoleDialog({
  projectId,
  member,
  close,
}: {
  projectId: string;
  member: Member;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [role, setRole] = useState(member.role);
  const [asked, setAsked] = useState<string | null>(null);
  const apply = useMutation({
    mutationFn: ({ to }: { from: string; to: string }) =>
      changeRole(queryClient, projectId, member.userId, to),
    onSuccess: async (_, { from, to }) => {
      setRole(to);
      setAsked(null);
      const admin = from === "admin" || to === "admin";
      toasts.add(
        {
          title: intl.formatMessage(messages.roleSaved),
          tone: "ok",
          // Undoing a promotion or a demotion would be one too: it is confirmed again instead.
          ...(!admin && {
            action: {
              label: intl.formatMessage(messages.undo),
              onAction: () => apply.mutate({ from: to, to: from }),
            },
          }),
        },
        { timeout: 8000 },
      );
      await refreshMembers(queryClient, projectId);
    },
  });
  const pick = (to: string) => {
    if (to === role) {
      setAsked(null);
      return;
    }
    if (to === "admin" || role === "admin") setAsked(to);
    else apply.mutate({ from: role, to });
  };
  const roleName = (id: string) => {
    const message = roleMessages[id as keyof typeof roleMessages];
    return message ? intl.formatMessage(message) : id;
  };
  return (
    <MemberDialog
      title={intl.formatMessage(messages.roleTitle)}
      isOpen
      close={close}
      guide="role-dialog"
    >
      <p className="text-sm font-medium">{member.email}</p>
      <RoleField value={asked ?? role} onChange={pick} />
      {asked !== null && (
        <div
          className="flex flex-col gap-2 rounded-control border border-warn/40 bg-warn/10 p-2"
          data-guide="role-confirm"
        >
          <p className="text-sm">
            {asked === "admin"
              ? intl.formatMessage(promoteMessage, { email: member.email })
              : intl.formatMessage(demoteMessage, { email: member.email, role: roleName(asked) })}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onPress={() => setAsked(null)}>
              <FormattedMessage {...messages.cancel} />
            </Button>
            <Button
              variant="primary"
              onPress={() => apply.mutate({ from: role, to: asked })}
              isPending={apply.isPending}
            >
              <FormattedMessage {...(asked === "admin" ? messages.promote : messages.demote)} />
            </Button>
          </div>
        </div>
      )}
      <Failure error={apply.error} />
      <div className="flex justify-end">
        <Button onPress={close}>
          <FormattedMessage {...messages.done} />
        </Button>
      </div>
    </MemberDialog>
  );
}

/** A member's flags and site (enforced by the server, not signed): each change applies at once. */
function AccessDialog({
  projectId,
  member,
  close,
}: {
  projectId: string;
  member: Member;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [access, setAccess] = useState<{ flags: MemberFlags; siteId: string | null }>({
    flags: member.flags,
    siteId: member.siteId,
  });
  const undoToast = useRef<string | null>(null);
  const apply = useMutation({
    mutationFn: (next: { flags: MemberFlags; siteId: string | null }) =>
      updateAccess(projectId, member.userId, next),
  });
  const change = (next: { flags: MemberFlags; siteId: string | null }, undoable = true) => {
    const before = access;
    setAccess(next);
    apply.mutate(next, {
      onError: () => setAccess(before),
      onSuccess: () => {
        // The table follows once the Undo is offered for this change, never before it.
        const refreshed = () => void refreshMembers(queryClient, projectId);
        if (!undoable) return refreshed();
        // One Undo at a time: the latest change's.
        if (undoToast.current) toasts.close(undoToast.current);
        undoToast.current = toasts.add(
          {
            title: intl.formatMessage(messages.saved),
            tone: "ok",
            action: {
              label: intl.formatMessage(messages.undo),
              onAction: () => change(before, false),
            },
          },
          { timeout: 8000 },
        );
        refreshed();
      },
    });
  };
  return (
    <MemberDialog
      title={intl.formatMessage(messages.accessTitle)}
      isOpen
      close={close}
      guide="access-dialog"
    >
      <p className="text-sm font-medium">{member.email}</p>
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.applyText} />
      </p>
      <FlagsField value={access.flags} onChange={(flags) => change({ ...access, flags })} />
      <SiteField
        projectId={projectId}
        value={access.siteId}
        onChange={(siteId) => change({ ...access, siteId })}
      />
      <Failure error={apply.error} />
      <div className="flex justify-end">
        <Button onPress={close}>
          <FormattedMessage {...messages.done} />
        </Button>
      </div>
    </MemberDialog>
  );
}

function RemoveDialog({
  projectId,
  member,
  holdsKey,
  open,
  close,
}: {
  projectId: string;
  member: Member;
  /** A member of the signed log: removing them rotates the project key, unless `open`. */
  holdsKey: boolean;
  /** The verified log makes the project open (YGG1 1.11: a removal does not rotate). */
  open: boolean;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => remove(queryClient, projectId, member),
    onSuccess: () =>
      done(
        queryClient,
        projectId,
        intl.formatMessage(
          holdsKey ? (open ? messages.removedOpen : messages.removed) : messages.revoked,
        ),
        close,
      ),
  });
  return (
    <MemberDialog
      title={intl.formatMessage(holdsKey ? messages.removeTitle : messages.revokeTitle)}
      isOpen
      close={close}
      guide="remove-dialog"
      alert
    >
      <p className="text-sm">
        <FormattedMessage
          {...(holdsKey ? (open ? removeOpenMessage : removeMessage) : revokeMessage)}
          values={{ email: member.email }}
        />
      </p>
      <Failure error={confirm.error} />
      <Actions onCancel={close}>
        <Button variant="danger" onPress={() => confirm.mutate()} isPending={confirm.isPending}>
          <FormattedMessage {...(holdsKey ? messages.removeMember : messages.revokeInvitation)} />
        </Button>
      </Actions>
    </MemberDialog>
  );
}

function ConfirmKeyDialog({
  projectId,
  member,
  review,
  close,
}: {
  projectId: string;
  member: Member;
  review: ConfirmReview;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  // A confirmed key change leaves the old keys able to open the current key: offer a rotation
  // (YGG1 1.3 §14.3, review finding R1-L3).
  const [shared, setShared] = useState(false);
  const share = useMutation({
    mutationFn: async () => {
      const candidate = candidateOf(member);
      if (!candidate) throw new Error("the member has no keys");
      return admit(queryClient, projectId, candidate, true);
    },
    onSuccess: async () => {
      if (review.reason !== "key-change") {
        return done(queryClient, projectId, intl.formatMessage(messages.keyShared), close);
      }
      toasts.add({ title: intl.formatMessage(messages.keyShared), tone: "ok" }, { timeout: 5000 });
      setShared(true);
      await refreshMembers(queryClient, projectId);
    },
  });
  const rotate = useMutation({
    mutationFn: () => rotateKey(queryClient, projectId),
    onSuccess: () => done(queryClient, projectId, intl.formatMessage(messages.keyRotated), close),
  });
  if (shared) {
    return (
      <MemberDialog
        title={intl.formatMessage(messages.rotateTitle)}
        isOpen
        close={close}
        guide="rotate-key-dialog"
      >
        <p className="text-sm">
          <FormattedMessage {...rotateOfferMessage} values={{ email: member.email }} />
        </p>
        <Failure error={rotate.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onPress={close}>
            <FormattedMessage {...messages.notNow} />
          </Button>
          <Button
            variant="primary"
            onPress={() => rotate.mutate()}
            isPending={rotate.isPending}
            data-guide="rotate-key"
          >
            <RefreshCw aria-hidden />
            <FormattedMessage {...messages.rotate} />
          </Button>
        </div>
      </MemberDialog>
    );
  }
  return (
    <MemberDialog
      title={intl.formatMessage(messages.confirmTitle)}
      isOpen
      close={close}
      guide="confirm-key-dialog"
    >
      <p className="text-sm">
        <FormattedMessage {...reasonMessages[review.reason]} values={{ email: member.email }} />
      </p>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-fg-muted">
          <FormattedMessage {...messages.safetyCode} />
        </span>
        <p
          className="rounded-control bg-subtle p-3 text-center font-mono text-lg tracking-wide"
          data-guide="safety-code"
          translate="no"
        >
          {review.safetyCode}
        </p>
      </div>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...compareMessage} values={{ email: member.email }} />
      </p>
      <Failure error={share.error} />
      <Actions onCancel={close}>
        <Button variant="primary" onPress={() => share.mutate()} isPending={share.isPending}>
          <ShieldCheck aria-hidden />
          <FormattedMessage {...messages.shareKey} />
        </Button>
      </Actions>
    </MemberDialog>
  );
}

/** The safety code of the admin and a member of the verified log, to read out (YGG1 §15). */
function SafetyCodeDialog({
  projectId,
  member,
  close,
}: {
  projectId: string;
  member: Member;
  close: () => void;
}) {
  const intl = useIntl();
  const code = useQuery({
    queryKey: [...KEYED, projectId, "safety-code", member.userId],
    queryFn: () => keyWorker().memberSafetyCode(projectId, member.userId),
  });
  return (
    <MemberDialog
      title={intl.formatMessage(messages.codeTitle)}
      isOpen
      close={close}
      guide="safety-code-dialog"
    >
      <p className="text-sm">
        <FormattedMessage {...codeTextMessage} values={{ email: member.email }} />
      </p>
      <Failure error={code.error} />
      {code.data && (
        <p
          className="rounded-control bg-subtle p-3 text-center font-mono text-lg tracking-wide"
          data-guide="safety-code"
          translate="no"
        >
          {code.data}
        </p>
      )}
      <div className="flex justify-end">
        <Button variant="primary" onPress={close}>
          <FormattedMessage {...messages.close} />
        </Button>
      </div>
    </MemberDialog>
  );
}

/** One member's key changes in the verified log. */
function HistoryDialog({
  projectId,
  member,
  names,
  close,
}: {
  projectId: string;
  member: Member;
  names: ReadonlyMap<string, string>;
  close: () => void;
}) {
  const intl = useIntl();
  return (
    <MemberDialog
      title={intl.formatMessage(messages.historyTitle)}
      isOpen
      close={close}
      guide="key-history-dialog"
    >
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...historyTextMessage} values={{ email: member.email }} />
      </p>
      <KeyHistory
        projectId={projectId}
        names={names}
        subjectId={member.userId}
        showResets={false}
      />
      <div className="flex justify-end">
        <Button variant="primary" onPress={close}>
          <FormattedMessage {...messages.close} />
        </Button>
      </div>
    </MemberDialog>
  );
}

/** Names for the key history: members by email (removed ones too), processors by entry. */
function useNames(projectId: string, keys: ProjectKeys | undefined): Map<string, string> {
  const members = useQuery(membersQuery(projectId));
  const names = new Map<string, string>();
  const log = keys?.log;
  if (log && !log.alert) for (const p of log.processors) names.set(p.id, p.entryId);
  for (const member of members.data ?? []) names.set(member.userId, member.email);
  return names;
}

async function done(queryClient: QueryClient, projectId: string, title: string, close: () => void) {
  toasts.add({ title, tone: "ok" }, { timeout: 5000 });
  close();
  await refreshMembers(queryClient, projectId);
}

/** Where a membership stands, and the confirmation a changed key waits for. */
function MemberState({
  projectId,
  member,
  onConfirm,
}: {
  projectId: string;
  member: Member;
  onConfirm: (review: ConfirmReview) => void;
}) {
  const intl = useIntl();
  const waiting = member.state === "awaiting_key" && !!member.keys;
  const review = useQuery({ ...keyReviewQuery(projectId, member), enabled: waiting });
  if (member.state === "active") {
    return (
      <Badge tone="ok">
        <FormattedMessage {...messages.stateActive} />
      </Badge>
    );
  }
  if (member.state === "invited") {
    return (
      <span className="flex flex-col items-start gap-0.5">
        <Badge tone="info">
          <FormattedMessage {...messages.stateInvited} />
        </Badge>
        <span className="text-xs text-fg-muted">
          <FormattedMessage {...messages.stateInvitedText} />
        </span>
      </span>
    );
  }
  if (!member.keys) {
    return (
      <span className="text-xs text-fg-muted">
        <FormattedMessage {...messages.stateNoKeys} />
      </span>
    );
  }
  if (review.isError) return <Failure error={review.error} />;
  const verdict = review.data;
  if (verdict?.kind === "confirm") {
    return (
      <span className="flex flex-col items-start gap-1">
        <Badge tone="warn" data-guide="member-needs-confirmation">
          <FormattedMessage {...messages.stateConfirm} />
        </Badge>
        <Button onPress={() => onConfirm(verdict)} data-guide="member-confirm-key">
          <KeyRound aria-hidden />
          <FormattedMessage {...messages.confirmKey} />
        </Button>
      </span>
    );
  }
  if (verdict?.kind === "unknown") {
    return (
      <span className="text-xs text-error-fg">
        <FormattedMessage {...messages.stateUnknown} />
      </span>
    );
  }
  return (
    <span role="status" className="text-xs text-fg-muted">
      {intl.formatMessage(messages.stateSharing)}
    </span>
  );
}

function Access({ projectId, member }: { projectId: string; member: Member }) {
  const sites = useSites(projectId);
  const site = member.siteId ? sites.find((s) => s.id === member.siteId)?.name : null;
  const flags = FLAGS.filter((flag) => member.flags[flag]);
  return (
    <span className="flex flex-wrap gap-1">
      <Badge>{site ?? <FormattedMessage {...messages.allSites} />}</Badge>
      {flags.map((flag) => (
        <Badge key={flag} tone="ash">
          <FormattedMessage {...flagMessages[flag]} />
        </Badge>
      ))}
    </span>
  );
}

/**
 * Explains why a keyed project is not active yet (spec §8: two admins hold the key). An open
 * project is active once keyed, its one admin being enough: nothing to explain there.
 */
function ActivationNotice({ project, members }: { project: Project; members: Member[] }) {
  if (project.status === "shell") {
    return (
      <p role="status" className="rounded-panel border border-line bg-subtle p-3 text-sm">
        <FormattedMessage {...messages.notKeyed} />
      </p>
    );
  }
  if (project.status !== "keyed" || project.open) return null;
  const holding = members.filter((m) => m.role === "admin" && m.state === "active").length;
  return (
    <p
      role="status"
      className="rounded-panel border border-warn/40 bg-warn/10 p-3 text-sm text-warn-fg"
      data-guide="two-admins"
    >
      <FormattedMessage {...twoAdminsMessage} values={{ holding }} />
    </p>
  );
}

function MembersTable({
  project,
  members,
  keys,
}: {
  project: Project;
  members: Member[];
  keys: ProjectKeys | undefined;
}) {
  const intl = useIntl();
  const { data: me } = useQuery(meQuery);
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);
  const log = keys?.log;
  const inLog = (member: Member) => log?.alert === null && log.members.includes(member.userId);
  // React Aria caches rendered rows per item: rows carry what they show besides the member.
  const rows = members.map((member) => ({
    id: member.userId,
    member,
    inLog: inLog(member),
    isMe: member.userId === me?.id,
  }));
  const names = useNames(project.id, keys);
  const onAction = (member: Member, key: string) => {
    if (
      key === "role" ||
      key === "access" ||
      key === "remove" ||
      key === "code" ||
      key === "history"
    ) {
      setDialog({ kind: key, member });
    }
  };
  const waiting = members.filter((member) => member.state === "awaiting_key" && member.keys);
  return (
    <>
      {waiting.length > 0 && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-control border border-warn/40 bg-warn/10 p-2 text-sm text-warn-fg"
          data-guide="members-waiting"
        >
          <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
          {intl.formatMessage(waitingMessage, {
            count: waiting.length,
            emails: intl.formatList(
              waiting.map((member) => member.email),
              { type: "conjunction" },
            ),
          })}
        </p>
      )}
      <Table aria-label={intl.formatMessage(messages.tableLabel)} data-guide="members-table">
        <TableHeader>
          <Column isRowHeader>{intl.formatMessage(messages.email)}</Column>
          <Column>{intl.formatMessage(messages.role)}</Column>
          <Column>{intl.formatMessage(messages.state)}</Column>
          <Column>{intl.formatMessage(messages.access)}</Column>
          <Column>
            <span className="sr-only">{intl.formatMessage(messages.actions)}</span>
          </Column>
        </TableHeader>
        <TableBody items={rows} renderEmptyState={() => intl.formatMessage(messages.noMembers)}>
          {({ member, inLog, isMe }) => (
            <Row data-guide="member-row">
              <Cell>
                {member.email}
                {isMe && (
                  <span className="ms-1 text-fg-muted">{intl.formatMessage(messages.you)}</span>
                )}
              </Cell>
              <Cell>
                <RoleName role={member.role} />
              </Cell>
              <Cell>
                <MemberState
                  projectId={project.id}
                  member={member}
                  onConfirm={(review) => setDialog({ kind: "confirm", member, review })}
                />
              </Cell>
              <Cell>
                <Access projectId={project.id} member={member} />
              </Cell>
              <Cell>
                <MenuTrigger>
                  <IconButton
                    icon={Ellipsis}
                    label={intl.formatMessage(actionsLabel, { email: member.email })}
                    data-guide="member-actions"
                  />
                  <Menu placement="bottom end" onAction={(key) => onAction(member, String(key))}>
                    {inLog ? (
                      <MenuItem id="role">
                        <UserRoundCog aria-hidden />
                        {intl.formatMessage(messages.changeRole)}
                      </MenuItem>
                    ) : null}
                    <MenuItem id="access">
                      <SlidersHorizontal aria-hidden />
                      {intl.formatMessage(messages.editAccess)}
                    </MenuItem>
                    {inLog && !isMe ? (
                      <MenuItem id="code">
                        <ShieldCheck aria-hidden />
                        {intl.formatMessage(messages.showSafetyCode)}
                      </MenuItem>
                    ) : null}
                    <MenuItem id="history">
                      <History aria-hidden />
                      {intl.formatMessage(messages.showHistory)}
                    </MenuItem>
                    <MenuItem id="remove">
                      <UserMinus aria-hidden />
                      {intl.formatMessage(
                        inLog ? messages.removeMember : messages.revokeInvitation,
                      )}
                    </MenuItem>
                  </Menu>
                </MenuTrigger>
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
      {dialog?.kind === "role" && (
        <RoleDialog projectId={project.id} member={dialog.member} close={close} />
      )}
      {dialog?.kind === "access" && (
        <AccessDialog projectId={project.id} member={dialog.member} close={close} />
      )}
      {dialog?.kind === "remove" && (
        <RemoveDialog
          projectId={project.id}
          member={dialog.member}
          holdsKey={inLog(dialog.member)}
          open={log?.alert === null && log.open}
          close={close}
        />
      )}
      {dialog?.kind === "code" && (
        <SafetyCodeDialog projectId={project.id} member={dialog.member} close={close} />
      )}
      {dialog?.kind === "history" && (
        <HistoryDialog projectId={project.id} member={dialog.member} names={names} close={close} />
      )}
      {dialog?.kind === "confirm" && (
        <ConfirmKeyDialog
          projectId={project.id}
          member={dialog.member}
          review={dialog.review}
          close={close}
        />
      )}
    </>
  );
}

/**
 * The members of a project the user manages: notices, the table and its dialogs. The members page
 * and the setup wizard's members step show it; the invite button is the caller's (`InviteDialog`).
 */
export function MembersPanel({ project }: { project: Project }) {
  const intl = useIntl();
  const projectId = project.id;
  const members = useQuery(membersQuery(projectId));
  const keys = useQuery(projectKeysQuery(projectId));
  // Share the key with new invitees whenever an admin opens the panel.
  const shared = useQuery({
    ...autoAdmitQuery(projectId),
    enabled: keys.isSuccess,
    refetchOnMount: "always",
  });
  const current = members.data?.filter((member) => member.state !== "removed");
  return (
    <>
      <KeyNotice projectId={projectId} keys={keys.data} />
      <Failure error={keys.error ?? shared.error ?? members.error} />
      {current && <ActivationNotice project={project} members={current} />}
      {!current && !members.isError && (
        <p role="status" className="text-sm text-fg-muted">
          {intl.formatMessage(messages.loading)}
        </p>
      )}
      {current && <MembersTable project={project} members={current} keys={keys.data} />}
      {project.demo && <JoinRequests projectId={projectId} />}
      {current && <TaskAssignments project={project} members={current} />}
      <KeyChanges projectId={projectId} keys={keys.data} />
    </>
  );
}

/**
 * Demo accounts that asked to join this demo project (spec §9): invite one (an invitation as any
 * other, which ends the request) or dismiss the request.
 */
function JoinRequests({ projectId }: { projectId: string }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const requests = useQuery(joinRequestsQuery(projectId));
  const dismiss = useMutation({
    mutationFn: (userId: string) => dismissJoinRequest(projectId, userId),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: joinRequestsQuery(projectId).queryKey }),
  });
  const rows = requests.data ?? [];
  return (
    <section className="flex flex-col gap-1.5" data-guide="join-requests">
      <h2 className="text-sm font-semibold">{intl.formatMessage(messages.joinTitle)}</h2>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.joinText} />
      </p>
      <Failure error={requests.error ?? dismiss.error} />
      <Table aria-label={intl.formatMessage(messages.joinTitle)}>
        <TableHeader>
          <Column isRowHeader>{intl.formatMessage(messages.joinPerson)}</Column>
          <Column>{intl.formatMessage(messages.email)}</Column>
          <Column>{intl.formatMessage(messages.joinAsked)}</Column>
          <Column>
            <span className="sr-only">{intl.formatMessage(messages.actions)}</span>
          </Column>
        </TableHeader>
        <TableBody
          items={rows.map((row) => ({ ...row, id: row.userId }))}
          renderEmptyState={() => intl.formatMessage(messages.joinNone)}
        >
          {(row) => (
            <Row data-guide="join-request-row">
              <Cell>
                {row.givenName && row.familyName
                  ? `${row.givenName} ${row.familyName}`
                  : intl.formatMessage(messages.joinNoProfile)}
                {row.institution && (
                  <span className="block text-xs text-fg-muted">{row.institution}</span>
                )}
              </Cell>
              <Cell>{row.email}</Cell>
              <Cell className="whitespace-nowrap">
                {intl.formatDate(row.requestedAt, { dateStyle: "medium" })}
              </Cell>
              <Cell>
                <div className="flex flex-wrap justify-end gap-1">
                  <InviteDialog
                    projectId={projectId}
                    initialEmail={row.email}
                    guide="join-request-invite"
                    variant="secondary"
                  />
                  <Button
                    variant="ghost"
                    isPending={dismiss.isPending && dismiss.variables === row.userId}
                    onPress={() => dismiss.mutate(row.userId)}
                    data-guide="join-request-dismiss"
                  >
                    <FormattedMessage {...messages.joinDismiss} />
                  </Button>
                </div>
              </Cell>
            </Row>
          )}
        </TableBody>
      </Table>
    </section>
  );
}

/** The project's key changes, with their signers. */
function KeyChanges({ projectId, keys }: { projectId: string; keys: ProjectKeys | undefined }) {
  const intl = useIntl();
  const names = useNames(projectId, keys);
  return (
    <section className="flex flex-col gap-1.5" data-guide="key-changes">
      <h2 className="text-sm font-semibold">{intl.formatMessage(messages.changesTitle)}</h2>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.changesText} />
      </p>
      <KeyHistory projectId={projectId} names={names} />
    </section>
  );
}

/** A project's members, for its admins: invite, roles, flags and sites, removal, key shares. */
export function MembersPage() {
  usePageGuide(TOURS.members);
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  const manages = !!project.data?.membership?.permissions.includes("members.manage");

  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p role="alert" className="mx-auto max-w-4xl text-sm">
          <FormattedMessage {...messages.notAdmin} />
        </p>
        <ProjectForgotten projectId={projectId} />
      </div>
    );
  }
  if (project.isError) return <Failure error={project.error} />;
  if (!project.data) {
    return (
      <p role="status" className="mx-auto max-w-4xl text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  const data = project.data;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">
            <FormattedMessage {...messages.title} />
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{data.title}</span>
            <StatusBadge status={data.status} />
          </div>
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.intro} />
          </p>
        </div>
        {manages && <InviteDialog projectId={projectId} guide="members-invite" open={data.open} />}
      </header>
      {manages ? (
        <MembersPanel project={data} />
      ) : (
        <p role="alert" className="text-sm">
          <FormattedMessage {...messages.notAdmin} />
        </p>
      )}
    </div>
  );
}
