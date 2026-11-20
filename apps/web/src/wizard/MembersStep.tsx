/**
 * Step 7, members (spec §8, §11 step 7): the members page's invite flow and table. An end-to-end
 * encrypted project needs at least two admins holding its key and becomes active once they do;
 * an open one is active once its key exists, the server's escrow keeping the key. Split tasks
 * show how their items would be shared among the annotators.
 */
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { InviteDialog } from "../people/dialogs.tsx";
import { MembersPanel } from "../people/panels.tsx";
import { HelpTip, Notice, type WizardState } from "./parts.tsx";
import { SplitPreview } from "./SplitPreview.tsx";

const messages = defineMessages({
  line: {
    id: "wizard.members.line",
    defaultMessage: "Invite now or after publishing.",
  },
  topic: { id: "wizard.members.topic", defaultMessage: "Admins and the project key" },
  why: {
    id: "wizard.members.why",
    defaultMessage:
      "A project needs at least two admins. If every admin loses access to their keys, nobody can recover the data, not even the operator. A second admin's app can also share the key with members whose keys were reset.",
  },
  whyOpen: {
    id: "wizard.members.whyOpen",
    defaultMessage:
      "The server keeps a copy of this open project's key, so one admin is enough: the key is not lost if an admin loses access. A second admin can still manage members when you cannot.",
  },
  active: {
    id: "wizard.members.active",
    defaultMessage: "Two admins hold the project key: the project is active.",
  },
  activeOpen: {
    id: "wizard.members.activeOpen",
    defaultMessage: "The project key exists: the project is active.",
  },
});

export function MembersStep({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const { project } = wizard;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 text-sm text-fg-muted">
          <FormattedMessage {...messages.line} />
        </p>
        <HelpTip topic={intl.formatMessage(messages.topic)}>
          <FormattedMessage {...(project.open ? messages.whyOpen : messages.why)} />
        </HelpTip>
        <div className="flex-1" />
        <InviteDialog projectId={project.id} />
      </div>
      {project.status === "active" ? (
        <Notice tone="ok" guide="wizard-active">
          <FormattedMessage {...(project.open ? messages.activeOpen : messages.active)} />
        </Notice>
      ) : null}
      <MembersPanel project={project} />
      <SplitPreview wizard={wizard} />
    </div>
  );
}
