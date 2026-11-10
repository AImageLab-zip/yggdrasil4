/**
 * Step 2, declarations and keys (spec §7, §8, §11 step 2): the anonymization declaration and the
 * acknowledgement that data is unrecoverable if every admin loses access, recorded in the audit
 * chain; then the project key pair, created in the crypto worker. Before the key exists, an admin
 * may make the project open (not end-to-end encrypted, spec §8): for good, and off by default. An
 * open project's admin may then make it a demo project (spec §9), and stop it being one, and choose
 * the tasks whose annotations its visitors see.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox } from "@yggdrasil/ui";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { DemoChoice, PublicTasksChoice } from "../projects/demo.tsx";
import { Failure, Notice, Section, type WizardState } from "./parts.tsx";
import { declarationsQuery, declare, escrowKeyQuery, keyProject } from "./setup.ts";

const messages = defineMessages({
  declarationsTitle: { id: "wizard.keys.declarationsTitle", defaultMessage: "Declarations" },
  declarationsText: {
    id: "wizard.keys.declarationsText",
    defaultMessage:
      "Required before the project gets its key. They are recorded in the project's audit chain with your account and the time.",
  },
  anonymization: {
    id: "wizard.keys.anonymization",
    defaultMessage:
      "I declare that only properly anonymized data will be distributed through this project. Apps remove identifying metadata, but identifying content in the pixels (burned-in text, faces, name tags) is the project admins' responsibility. The server cannot verify anonymization: it sees only ciphertext.",
  },
  unrecoverable: {
    id: "wizard.keys.unrecoverable",
    defaultMessage:
      "I understand that if every admin of this project loses access to their keys and the project is end-to-end encrypted, nobody can recover the data, including the operator and AImageLab, so it needs at least two admins. If the project is open, the server keeps a copy of its key: the data stays recoverable and one admin is enough.",
  },
  record: { id: "wizard.keys.record", defaultMessage: "Record declarations" },
  keysTitle: { id: "wizard.keys.keysTitle", defaultMessage: "Project key" },
  keysText: {
    id: "wizard.keys.keysText",
    defaultMessage:
      "Your app creates the project's key pair and signs its public key. Only members' apps ever hold the private key; the server stores it wrapped to each member.",
  },
  create: { id: "wizard.keys.create", defaultMessage: "Create the project key" },
  open: {
    id: "wizard.keys.open",
    defaultMessage:
      "Not end-to-end encrypted: public data only. The server keeps the project key and gives it to members itself, so the operator can read everything in this project. Data is still de-identified in the browser. This cannot be changed once the key exists.",
  },
  isOpen: {
    id: "wizard.keys.isOpen",
    defaultMessage:
      "This project is not end-to-end encrypted: the server holds its key. Use it for public data only.",
  },
  declareFirst: {
    id: "wizard.keys.declareFirst",
    defaultMessage: "Record the declarations first.",
  },
});

const declaredMessage = defineMessage<{ who: string; when: Date }>({
  id: "wizard.keys.declared",
  defaultMessage: "Declarations recorded by {who} on {when, date, medium} at {when, time, short}.",
});

const keyedMessage = defineMessage<{ epoch: number }>({
  id: "wizard.keys.keyed",
  defaultMessage: "The project key exists (epoch {epoch}).",
});

const youMessage = defineMessage({ id: "wizard.keys.you", defaultMessage: "you" });
const anotherAdminMessage = defineMessage({
  id: "wizard.keys.anotherAdmin",
  defaultMessage: "another admin",
});

function Declarations({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const projectId = wizard.project.id;
  const declared = useQuery(declarationsQuery(projectId));
  const { data: me } = useQuery(meQuery);
  const [anonymization, setAnonymization] = useState(false);
  const [unrecoverable, setUnrecoverable] = useState(false);
  const record = useMutation({ mutationFn: () => declare(queryClient, projectId) });
  const event = declared.data;
  return (
    <Section title={intl.formatMessage(messages.declarationsTitle)} guide="wizard-declarations">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.declarationsText} />
      </p>
      <Checkbox
        isSelected={!!event || anonymization}
        onChange={setAnonymization}
        isDisabled={!!event}
        data-guide="declare-anonymization"
      >
        <FormattedMessage {...messages.anonymization} />
      </Checkbox>
      <Checkbox
        isSelected={!!event || unrecoverable}
        onChange={setUnrecoverable}
        isDisabled={!!event}
        data-guide="declare-unrecoverable"
      >
        <FormattedMessage {...messages.unrecoverable} />
      </Checkbox>
      <Failure error={declared.error ?? record.error} />
      {event ? (
        <Notice tone="ok" guide="declarations-recorded">
          <FormattedMessage
            {...declaredMessage}
            values={{
              who: intl.formatMessage(event.actorId === me?.id ? youMessage : anotherAdminMessage),
              when: new Date(event.occurredAt),
            }}
          />
        </Notice>
      ) : (
        <Button
          variant="primary"
          className="self-start"
          isDisabled={!anonymization || !unrecoverable || declared.isPending}
          isPending={record.isPending}
          onPress={() => record.mutate()}
        >
          <ShieldCheck aria-hidden />
          <FormattedMessage {...messages.record} />
        </Button>
      )}
    </Section>
  );
}

function ProjectKey({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { project } = wizard;
  const [open, setOpen] = useState(false);
  const escrow = useQuery({ ...escrowKeyQuery(project.id), enabled: project.epoch === 0 });
  const create = useMutation({
    mutationFn: () => keyProject(queryClient, project.id, { open }),
  });
  return (
    <Section title={intl.formatMessage(messages.keysTitle)} guide="wizard-project-key">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.keysText} />
      </p>
      <Failure error={create.error} />
      {project.epoch > 0 ? (
        <>
          <Notice tone="ok" guide="project-keyed">
            <FormattedMessage {...keyedMessage} values={{ epoch: project.epoch }} />
          </Notice>
          {project.open && (
            <Notice tone="warn" guide="project-open">
              <FormattedMessage {...messages.isOpen} />
            </Notice>
          )}
          <DemoChoice project={project} />
          <PublicTasksChoice project={project} />
        </>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {escrow.data && (
            <Checkbox isSelected={open} onChange={setOpen} data-guide="project-open-choice">
              <FormattedMessage {...messages.open} />
            </Checkbox>
          )}
          {!wizard.declared && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.declareFirst} />
            </p>
          )}
          <Button
            variant="primary"
            isDisabled={!wizard.declared}
            isPending={create.isPending}
            onPress={() => create.mutate()}
          >
            <KeyRound aria-hidden />
            <FormattedMessage {...messages.create} />
          </Button>
        </div>
      )}
    </Section>
  );
}

export function KeysStep({ wizard }: { wizard: WizardState }) {
  return (
    <div className="flex flex-col gap-4">
      <Declarations wizard={wizard} />
      <ProjectKey wizard={wizard} />
    </div>
  );
}
