/**
 * Step 7, members (spec §8, §11 step 7): the members page's invite flow and table. The project
 * needs at least two admins holding its key; it becomes active once they do. Split tasks show
 * how their items would be shared among the annotators.
 */
import { useQuery } from "@tanstack/react-query";
import { defineMessage, defineMessages, FormattedMessage } from "react-intl";
import { InviteDialog, MembersPanel } from "../pages/Members.tsx";
import { membersQuery } from "../projects/members.ts";
import { Notice, type WizardState } from "./parts.tsx";
import { SplitPreview } from "./SplitPreview.tsx";

const messages = defineMessages({
  why: {
    id: "wizard.members.why",
    defaultMessage:
      "A project needs at least two admins. If every admin loses access to their keys, nobody can recover the data, not even the operator. A second admin's app can also share the key with members whose keys were reset.",
  },
  active: {
    id: "wizard.members.active",
    defaultMessage: "Two admins hold the project key: the project is active.",
  },
});

const adminsMessage = defineMessage<{ admins: number }>({
  id: "wizard.members.admins",
  defaultMessage:
    "{admins, plural, one {# admin} other {# admins}} invited or holding the key; at least 2 are required.",
});

export function MembersStep({ wizard }: { wizard: WizardState }) {
  const { project } = wizard;
  const members = useQuery(membersQuery(project.id));
  const admins = (members.data ?? []).filter(
    (member) => member.role === "admin" && member.state !== "removed",
  ).length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <p className="min-w-0 flex-1 text-sm text-fg-muted">
          <FormattedMessage {...messages.why} />
        </p>
        <InviteDialog projectId={project.id} />
      </div>
      {project.status === "active" ? (
        <Notice tone="ok" guide="wizard-active">
          <FormattedMessage {...messages.active} />
        </Notice>
      ) : (
        members.data && (
          <Notice tone={admins >= 2 ? "info" : "warn"} guide="wizard-admin-count">
            <FormattedMessage {...adminsMessage} values={{ admins }} />
          </Notice>
        )
      )}
      <MembersPanel project={project} />
      <SplitPreview wizard={wizard} />
    </div>
  );
}
