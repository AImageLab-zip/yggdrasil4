/**
 * Step 2, declarations and keys (spec §7, §8, §11 step 2): the anonymization declaration and the
 * acknowledgement that data is unrecoverable if every admin loses access, recorded in the audit
 * chain; then the project key pair, created in the crypto worker. Before the key exists, an admin
 * may make the project open (not end-to-end encrypted, spec §8): for good, and off by default. An
 * open project's admin may then make it a demo project (spec §9), and stop it being one, and choose
 * the tasks whose annotations its visitors see.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, Dialog, Modal } from "@yggdrasil/ui";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { meQuery } from "../auth/session.ts";
import { DemoChoice, PublicTasksChoice } from "../projects/demo.tsx";
import { Failure, Notice, Section, type WizardState } from "./parts.tsx";
import { declarationsQuery, declare, escrowKeyQuery, keyProject } from "./setup.ts";

const messages = defineMessages({
  declarationsTitle: { id: "wizard.keys.declarationsTitle", defaultMessage: "Declarations" },
  declarationsText: {
    id: "wizard.keys.declarationsText",
    defaultMessage:
      "Required before the project key. Recorded in the project's audit chain with your account and the time. The server cannot verify anonymization: it sees only ciphertext.",
  },
  anonymization: {
    id: "wizard.keys.anonymization",
    defaultMessage:
      "I declare that only properly anonymized data will be distributed through this project. Identifying content in the pixels (burned-in text, faces, name tags) is the admins' responsibility.",
  },
  unrecoverable: {
    id: "wizard.keys.unrecoverable",
    defaultMessage:
      "If every admin of an end-to-end encrypted project loses their keys, nobody can recover the data, not even the operator.",
  },
  record: { id: "wizard.keys.record", defaultMessage: "Record declarations" },
  keysTitle: { id: "wizard.keys.keysTitle", defaultMessage: "Project key" },
  keysText: {
    id: "wizard.keys.keysText",
    defaultMessage:
      "Your app creates the project's key pair and signs its public key. An end-to-end encrypted project's private key reaches the server only wrapped to each member.",
  },
  create: { id: "wizard.keys.create", defaultMessage: "Create the project key" },
  createE2e: { id: "wizard.keys.createE2e", defaultMessage: "Create an end-to-end key" },
  createOpen: { id: "wizard.keys.createOpen", defaultMessage: "Create a server-held key" },
  confirmOpenTitle: {
    id: "wizard.keys.confirmOpenTitle",
    defaultMessage: "Server encrypted, for good?",
  },
  confirmOpenText: {
    id: "wizard.keys.confirmOpenText",
    defaultMessage:
      "The server keeps this project's key, so the operator can read everything in it. Public data only. This cannot be changed once the key exists.",
  },
  cancel: { id: "wizard.keys.cancel", defaultMessage: "Cancel" },
  readers: { id: "wizard.keys.readers", defaultMessage: "Who can read the data?" },
  e2e: { id: "wizard.keys.e2e", defaultMessage: "End-to-end encrypted" },
  e2eText: {
    id: "wizard.keys.e2eText",
    defaultMessage: "Only members' devices read the data. Needs two admins.",
  },
  open: { id: "wizard.keys.open", defaultMessage: "Server encrypted" },
  openText: {
    id: "wizard.keys.openText",
    defaultMessage:
      "Public data only: the server holds the key, so the operator can read everything.",
  },
  forGood: {
    id: "wizard.keys.forGood",
    defaultMessage: "This cannot be changed once the key exists.",
  },
  isOpen: {
    id: "wizard.keys.isOpen",
    defaultMessage: "Not end-to-end encrypted: the server holds the key. Public data only.",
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

const keyedMessage = defineMessage({
  id: "wizard.keys.keyed",
  defaultMessage: "The project key exists.",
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
    <Section
      title={intl.formatMessage(messages.declarationsTitle)}
      guide="wizard-declarations"
      help={<FormattedMessage {...messages.declarationsText} />}
    >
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

/** One of the two ways to protect the data, as a card to choose. */
function ProtectionCard({
  value,
  title,
  text,
}: {
  value: string;
  title: MessageDescriptor;
  text: MessageDescriptor;
}) {
  return (
    <Radio
      value={value}
      className="flex cursor-default flex-col gap-1 rounded-panel border-2 border-line bg-surface p-3 text-start outline-none data-focus-visible:focus-ring data-hovered:border-line-strong data-selected:border-ash-600 data-selected:bg-ash-50"
    >
      <span className="text-sm font-semibold">
        <FormattedMessage {...title} />
      </span>
      <span className="text-sm text-fg-muted">
        <FormattedMessage {...text} />
      </span>
    </Radio>
  );
}

function ProjectKey({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { project } = wizard;
  const [open, setOpen] = useState(false);
  // The server-held choice is confirmed in a dialog before the key exists.
  const [confirming, setConfirming] = useState(false);
  const escrow = useQuery({ ...escrowKeyQuery(project.id), enabled: project.epoch === 0 });
  const create = useMutation({
    mutationFn: () => keyProject(queryClient, project.id, { open }),
  });
  return (
    <Section
      title={intl.formatMessage(
        project.epoch > 0 || !escrow.data ? messages.keysTitle : messages.readers,
      )}
      guide="wizard-project-key"
      help={<FormattedMessage {...messages.keysText} />}
    >
      <Failure error={create.error} />
      {project.epoch > 0 ? (
        <>
          <Notice tone="ok" guide="project-keyed">
            <FormattedMessage {...keyedMessage} />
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
            <RadioGroup
              aria-label={intl.formatMessage(messages.readers)}
              value={open ? "open" : "e2e"}
              onChange={(value) => setOpen(value === "open")}
              className="grid w-full gap-3 lg:grid-cols-2"
              data-guide="project-open-choice"
            >
              <ProtectionCard value="e2e" title={messages.e2e} text={messages.e2eText} />
              <ProtectionCard value="open" title={messages.open} text={messages.openText} />
              <p className="text-xs text-fg-muted lg:col-span-2">
                <FormattedMessage {...messages.forGood} />
              </p>
            </RadioGroup>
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
            onPress={() => (open ? setConfirming(true) : create.mutate())}
            data-guide="project-key-create"
          >
            <KeyRound aria-hidden />
            <FormattedMessage
              {...(!escrow.data
                ? messages.create
                : open
                  ? messages.createOpen
                  : messages.createE2e)}
            />
          </Button>
          <Modal isOpen={confirming} onOpenChange={setConfirming}>
            <Dialog title={intl.formatMessage(messages.confirmOpenTitle)} role="alertdialog">
              <p className="text-sm">
                <FormattedMessage {...messages.confirmOpenText} />
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onPress={() => setConfirming(false)}>
                  <FormattedMessage {...messages.cancel} />
                </Button>
                <Button
                  variant="primary"
                  onPress={() => {
                    setConfirming(false);
                    create.mutate();
                  }}
                >
                  <FormattedMessage {...messages.createOpen} />
                </Button>
              </div>
            </Dialog>
          </Modal>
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
