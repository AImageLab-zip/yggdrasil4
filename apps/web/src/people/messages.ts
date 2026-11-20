import { defineMessage, defineMessages, type MessageDescriptor } from "react-intl";
import type { KeyReview } from "../crypto/service.ts";
import type { Member, MemberFlags } from "../projects/members.ts";

export const messages = defineMessages({
  title: { id: "members.title", defaultMessage: "People" },
  adminsTitle: { id: "members.adminsTitle", defaultMessage: "Admins of this project" },
  adminsText: {
    id: "members.adminsText",
    defaultMessage: "Admins manage access: ask one of them for a role, a site or upload rights.",
  },
  loading: { id: "members.loading", defaultMessage: "Loading members…" },
  invite: { id: "members.invite", defaultMessage: "Invite" },
  joinTitle: { id: "members.join.title", defaultMessage: "Requests to join" },
  joinText: {
    id: "members.join.text",
    defaultMessage: "Demo users asking to join.",
  },
  joinPerson: { id: "members.join.person", defaultMessage: "Person" },
  joinAsked: { id: "members.join.asked", defaultMessage: "Asked" },
  joinNone: { id: "members.join.none", defaultMessage: "No requests to join." },
  joinNoProfile: { id: "members.join.noProfile", defaultMessage: "No profile yet" },
  joinDismiss: { id: "members.join.dismiss", defaultMessage: "Dismiss" },
  tableLabel: { id: "members.tableLabel", defaultMessage: "Project members" },
  email: { id: "members.email", defaultMessage: "Email" },
  emailInvalid: { id: "members.emailInvalid", defaultMessage: "Enter an email address." },
  role: { id: "members.role", defaultMessage: "Role" },
  person: { id: "members.person", defaultMessage: "Person" },
  sites: { id: "members.sites", defaultMessage: "Sites" },
  permissions: { id: "members.permissions", defaultMessage: "Permissions" },
  added: { id: "members.added", defaultMessage: "Added" },
  none: { id: "members.none", defaultMessage: "None" },
  everything: { id: "members.permissions.everything", defaultMessage: "Everything" },
  readOnly: { id: "members.permissions.readOnly", defaultMessage: "Read only" },
  invitePeople: { id: "members.invitePeople", defaultMessage: "Invite people" },
  views: { id: "members.views", defaultMessage: "People views" },
  viewPeople: { id: "members.view.people", defaultMessage: "People" },
  viewReaders: { id: "members.view.readers", defaultMessage: "Readers" },
  viewRequests: { id: "members.view.requests", defaultMessage: "Requests" },
  keyChangesLink: { id: "members.keyChangesLink", defaultMessage: "Key changes" },
  readersNone: {
    id: "members.readers.none",
    defaultMessage: "No task assigns readers. Assign them in Settings, Tasks.",
  },
  autoAccess: {
    id: "members.autoAccess",
    defaultMessage: "Access is granted when an admin opens the app or this page.",
  },
  needsYouTitle: { id: "members.needsYou.title", defaultMessage: "Needs you" },
  needsYouText: {
    id: "members.needsYou.text",
    defaultMessage: "Compare safety codes before granting access.",
  },
  compareCode: { id: "members.needsYou.compare", defaultMessage: "Compare the safety code" },
  rolesTitle: { id: "members.roles.title", defaultMessage: "Roles" },
  protectionTitle: { id: "members.protection.title", defaultMessage: "Data protection" },
  protectionE2e: {
    id: "members.protection.e2e",
    defaultMessage: "End-to-end encrypted. Removing someone changes the key.",
  },
  protectionOpen: {
    id: "members.protection.open",
    defaultMessage: "Open: the server holds the key and admits annotators and viewers.",
  },
  emails: { id: "members.emails", defaultMessage: "Emails" },
  emailsHelp: {
    id: "members.emailsHelp",
    defaultMessage: "Comma-separated",
  },
  access: { id: "members.access", defaultMessage: "Access" },
  actions: { id: "members.actions", defaultMessage: "Actions" },
  you: { id: "members.you", defaultMessage: "(you)" },
  noMembers: { id: "members.noMembers", defaultMessage: "No members." },
  allSites: { id: "members.allSites", defaultMessage: "All sites" },
  stateActive: { id: "members.state.active", defaultMessage: "Has access" },
  stateInvited: { id: "members.state.invited", defaultMessage: "Invited, not joined" },
  stateNoKeys: {
    id: "members.state.noKeys",
    defaultMessage: "Awaiting new keys",
  },
  stateSharing: { id: "members.state.sharing", defaultMessage: "Getting access…" },
  stateUnknown: {
    id: "members.state.unknown",
    defaultMessage: "Unverifiable: no access",
  },
  confirmKey: { id: "members.confirmKey", defaultMessage: "Confirm key" },
  openMember: {
    id: "members.openMember",
    defaultMessage: "Open project: joins once keys are set up.",
  },
  openAdmin: {
    id: "members.openAdmin",
    defaultMessage: "Admins wait for an admin to share the key. Invite as annotator to admit now.",
  },
  showSafetyCode: { id: "members.showSafetyCode", defaultMessage: "Safety code" },
  showHistory: { id: "members.showHistory", defaultMessage: "Key history" },
  codeTitle: { id: "members.codeTitle", defaultMessage: "Safety code" },
  historyTitle: { id: "members.historyTitle", defaultMessage: "Key history" },
  changesTitle: { id: "members.changesTitle", defaultMessage: "Key changes" },
  changesText: {
    id: "members.changesText",
    defaultMessage: "Who joined, left or changed role, as the signed history says.",
  },
  openKeyChanges: { id: "members.openKeyChanges", defaultMessage: "Open key changes" },
  close: { id: "members.close", defaultMessage: "Close" },
  changeRole: { id: "members.changeRole", defaultMessage: "Change role" },
  editAccess: { id: "members.editAccess", defaultMessage: "Permissions and site" },
  removeMember: { id: "members.removeMember", defaultMessage: "Remove" },
  revokeInvitation: { id: "members.revokeInvitation", defaultMessage: "Revoke invitation" },
  cancel: { id: "members.cancel", defaultMessage: "Cancel" },
  done: { id: "members.done", defaultMessage: "Done" },
  undo: { id: "members.undo", defaultMessage: "Undo" },
  applyText: {
    id: "members.applyText",
    defaultMessage: "Changes apply immediately.",
  },
  inviteTitle: { id: "members.inviteTitle", defaultMessage: "Invite a member" },
  inviteText: {
    id: "members.inviteText",
    defaultMessage: "They sign in and set up keys; an admin then shares the project key.",
  },
  sendInvitation: { id: "members.sendInvitation", defaultMessage: "Send invitation" },
  flags: { id: "members.flags", defaultMessage: "Permissions" },
  site: { id: "members.site", defaultMessage: "Site" },
  siteDescription: {
    id: "members.siteDescription",
    defaultMessage: "Sees and uploads only that site's patients.",
  },
  roleTitle: { id: "members.roleTitle", defaultMessage: "Change role" },
  accessTitle: { id: "members.accessTitle", defaultMessage: "Permissions and site" },
  removeTitle: { id: "members.removeTitle", defaultMessage: "Remove member" },
  revokeTitle: { id: "members.revokeTitle", defaultMessage: "Revoke invitation" },
  confirmTitle: { id: "members.confirmTitle", defaultMessage: "Confirm a key" },
  safetyCode: { id: "members.safetyCode", defaultMessage: "Safety code" },
  shareKey: { id: "members.shareKey", defaultMessage: "Codes match: share key" },
  notKeyed: {
    id: "members.notKeyed",
    defaultMessage: "No project key yet. Invitations wait until set up.",
  },
  invited: { id: "members.invited", defaultMessage: "Invitation sent" },
  saved: { id: "members.saved", defaultMessage: "Updated" },
  roleSaved: { id: "members.roleSaved", defaultMessage: "Role changed" },
  promote: { id: "members.promote", defaultMessage: "Make admin" },
  demote: { id: "members.demote", defaultMessage: "Remove admin role" },
  removed: { id: "members.removed", defaultMessage: "Removed; key renewed" },
  removedOpen: { id: "members.removedOpen", defaultMessage: "Removed" },
  revoked: { id: "members.revoked", defaultMessage: "Invitation revoked" },
  keyShared: { id: "members.keyShared", defaultMessage: "Project key shared" },
  rotateTitle: { id: "members.rotateTitle", defaultMessage: "Renew the project key" },
  rotate: { id: "members.rotate", defaultMessage: "Renew project key" },
  notNow: { id: "members.notNow", defaultMessage: "Not now" },
  keyRotated: { id: "members.keyRotated", defaultMessage: "Project key renewed" },
});

export const flagMessages = defineMessages({
  canUpload: { id: "members.flag.canUpload", defaultMessage: "Can upload" },
  canRunProcessors: { id: "members.flag.canRunProcessors", defaultMessage: "Can run processors" },
}) satisfies Record<keyof MemberFlags, MessageDescriptor>;

export const FLAGS = Object.keys(flagMessages) as (keyof MemberFlags)[];

export type ConfirmReview = Extract<KeyReview, { kind: "confirm" }>;

export const codeTextMessage = defineMessage<{ email: string }>({
  id: "members.codeText",
  defaultMessage: "Read this code to {email} by phone or in person when they ask.",
});

export const historyTextMessage = defineMessage<{ email: string }>({
  id: "members.historyText",
  defaultMessage: "Key changes of {email}, with signers.",
});

export const reasonMessages: Record<ConfirmReview["reason"], MessageDescriptor> = {
  "key-change": defineMessage<{ email: string }>({
    id: "members.reason.keyChange",
    defaultMessage: "{email} has new keys (e.g. after a reset).",
  }),
  "known-person": defineMessage<{ email: string }>({
    id: "members.reason.knownPerson",
    defaultMessage: "{email} had other keys before. Verify the code.",
  }),
  "trust-unreadable": defineMessage<{ email: string }>({
    id: "members.reason.trustUnreadable",
    defaultMessage: "Key history unreadable. Share only if {email} confirms the code.",
  }),
  "keys-of-another": defineMessage<{ email: string }>({
    id: "members.reason.keysOfAnother",
    defaultMessage:
      "These keys belong to another account. Share only if {email} confirms the code.",
  }),
};

export const rotateOfferMessage = defineMessage<{ email: string }>({
  id: "members.rotateOffer",
  defaultMessage:
    "Key shared with {email}. Their old keys still open current data: renew the key now if a device was lost.",
});

export const compareMessage = defineMessage<{ email: string }>({
  id: "members.compare",
  defaultMessage: "Compare with {email} by phone or in person. Share only if every digit matches.",
});

export const twoAdminsMessage = defineMessage<{ holding: number }>({
  id: "members.twoAdmins",
  defaultMessage:
    "Activates when two admins hold the key ({holding, plural, =0 {none yet} one {# now} other {# now}}). Invite a second admin.",
});

export const waitingForMessage = defineMessage<{ email: string }>({
  id: "members.waitingFor",
  defaultMessage:
    "Activates when two admins hold the key: waiting for {email} to sign in and set up their keys.",
});

export const shareWithMessage = defineMessage<{ email: string }>({
  id: "members.shareWith",
  defaultMessage:
    "Activates when two admins hold the key: share it with {email} (their row below; compare the safety code if asked).",
});

export const removeMessage = defineMessage<{ email: string }>({
  id: "members.removeText",
  defaultMessage:
    "{email} loses access; the project key is renewed. Copies they already opened or downloaded stay with them.",
});

export const removeOpenMessage = defineMessage<{ email: string }>({
  id: "members.removeOpenText",
  defaultMessage: "{email} loses access. Open project: the key is not renewed.",
});

export const removeSelfMessage = defineMessage<{ email: string }>({
  id: "members.removeSelfText",
  defaultMessage: "You leave the project and lose access to its data.",
});

export const revokeMessage = defineMessage<{ email: string }>({
  id: "members.revokeText",
  defaultMessage: "The invitation stops working.",
});

export const promoteMessage = defineMessage<{ email: string }>({
  id: "members.promoteText",
  defaultMessage: "{email} can manage members, keys, settings and processors.",
});
export const demoteMessage = defineMessage<{ email: string; role: string }>({
  id: "members.demoteText",
  defaultMessage: "{email} becomes {role}.",
});

export const actionsLabel = defineMessage<{ email: string }>({
  id: "members.actionsLabel",
  defaultMessage: "Actions for {email}",
});

export type DialogState =
  | {
      readonly kind: "role" | "access" | "remove" | "code" | "history";
      readonly member: Member;
    }
  | { readonly kind: "confirm"; readonly member: Member; readonly review: ConfirmReview }
  | null;

/** What each role may do, for the roles legend. */
export const roleTexts = defineMessages({
  admin: {
    id: "members.roleText.admin",
    defaultMessage: "People, settings, processors",
  },
  annotator: { id: "members.roleText.annotator", defaultMessage: "Works through the queue" },
  viewer: { id: "members.roleText.viewer", defaultMessage: "Reads, cannot change" },
});

export const needsKeyMessage = defineMessage<{ email: string }>({
  id: "members.needsYou.newKeys",
  defaultMessage: "{email} has new keys",
});

export const invitedCountMessage = defineMessage<{ count: number }>({
  id: "members.invitedCount",
  defaultMessage: "{count, plural, one {Invitation sent} other {# invitations sent}}",
});

export const sendInvitationsMessage = defineMessage<{ count: number }>({
  id: "members.sendInvitations",
  defaultMessage: "{count, plural, one {Send invitation} other {Send # invitations}}",
});

export const notEmailsMessage = defineMessage<{ count: number; emails: string }>({
  id: "members.notEmails",
  defaultMessage:
    "{count, plural, one {Not an email address} other {Not email addresses}}: {emails}",
});

export const inviteFailedMessage = defineMessage<{ email: string; error: string }>({
  id: "members.inviteFailed",
  defaultMessage: "{email}: {error}",
});
