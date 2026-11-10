/**
 * Registering a processor (spec §10, §11 step 6): the admin chooses the descriptor file and pastes
 * the operator's public keys; the app checks the descriptor against the manifest entry that
 * enables it, as the server does, and the crypto worker signs the registration. The token is
 * shown once, with the registration ID the operator configures and the project's root, the trust
 * anchor the processor checks the log against (specs/ygg1 §14.2). Full-project access needs an
 * explicit confirmation before anything is signed. For a processor this installation runs, the
 * catalog entry's keys are filled in and no token is shown: the processor collects its
 * registration itself (`installation.ts`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Manifest, ManifestProcessor } from "@yggdrasil/specs";
import {
  Button,
  Checkbox,
  Dialog,
  Modal,
  Select,
  SelectItem,
  TextArea,
  TextField,
} from "@yggdrasil/ui";
import { FileUp, KeyRound } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { FileTrigger } from "react-aria-components";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { useInstitution } from "../api/instance.ts";
import { errorMessage } from "../errors.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { type Processor, register } from "./api.ts";
import { bytesOf, type OfferedProcessor, offeredProcessorsQuery } from "./catalog.ts";
import {
  type EntryProblem,
  entryProblems,
  type InputProblem,
  isProblem,
  type ParsedDescriptor,
  type PublicKeys,
  parseDescriptor,
  parsePublicKeys,
  registrationProblems,
  requiredInputs,
} from "./descriptor.ts";
import { installationProcessorFor, offersFor } from "./installation.ts";
import {
  forgetDescriptor,
  hexOf,
  type KeptDescriptor,
  keptDescriptorsQuery,
  keptFor,
} from "./keptDescriptors.ts";
import { inputText } from "./stacking.tsx";
import { waitingFor } from "./trigger.ts";

const messages = defineMessages({
  title: { id: "processors.register.title", defaultMessage: "Register a processor" },
  chooseFile: {
    id: "processors.register.chooseFile",
    defaultMessage: "Choose the descriptor file",
  },
  descriptor: { id: "processors.register.descriptor", defaultMessage: "Descriptor (JSON)" },
  descriptorHelp: {
    id: "processors.register.descriptorHelp",
    defaultMessage:
      "The registration commits to these exact bytes, and the processor refuses to run with a different file: choose the file it runs with.",
  },
  keys: { id: "processors.register.keys", defaultMessage: "Public keys" },
  keysHelp: {
    id: "processors.register.keysHelp",
    defaultMessage: "What `ygg-processor public-keys` prints on the operator's machine.",
  },
  entry: { id: "processors.register.entry", defaultMessage: "Manifest entry" },
  noEntry: {
    id: "processors.register.noEntry",
    defaultMessage:
      "Every processor entry of the manifest is registered. Add an entry in the setup wizard's Processors step first.",
  },
  openWizard: { id: "processors.register.openWizard", defaultMessage: "Open the Processors step" },
  register: { id: "processors.register.submit", defaultMessage: "Sign and register" },
  cancel: { id: "processors.register.cancel", defaultMessage: "Cancel" },
  notJson: { id: "processors.register.notJson", defaultMessage: "Not JSON text." },
  badKeys: {
    id: "processors.register.badKeys",
    defaultMessage: "Expected an object with two different base64 keys, x25519 and ed25519.",
  },
  fullAccess: {
    id: "processors.register.fullAccess",
    defaultMessage:
      "This processor asks for full-project access: it receives the project key like a member, and every member sees a badge.",
  },
  perJob: {
    id: "processors.register.perJob",
    defaultMessage: "Per-job access: each job grants only the keys of its inputs.",
  },
  notInManifest: {
    id: "processors.problem.notInManifest",
    defaultMessage: "The manifest has no such processor entry.",
  },
  accessMismatch: {
    id: "processors.problem.accessMismatch",
    defaultMessage: "The entry and the descriptor name different access.",
  },
  unsupportedTrigger: {
    id: "processors.problem.unsupportedTrigger",
    defaultMessage: "The descriptor does not support the entry's trigger.",
  },
  voice: {
    id: "processors.register.voice",
    defaultMessage:
      "A transcription processor receives readers' voices while they dictate, and none of the project's data. It declares that it keeps no audio; register only one whose operator you trust with voices.",
  },
  confirmFull: {
    id: "processors.register.confirmFull",
    defaultMessage:
      "I give this processor the project key: it can decrypt all of the project's data, and every member sees a badge for it.",
  },
  tokenTitle: { id: "processors.token.title", defaultMessage: "Processor token" },
  tokenOnce: {
    id: "processors.token.once",
    defaultMessage:
      "Shown once: the server keeps only its hash. Give the registration ID, the token and the project root to the processor's operator, through a channel you trust.",
  },
  registrationId: { id: "processors.token.registrationId", defaultMessage: "Registration ID" },
  token: { id: "processors.token.token", defaultMessage: "Token" },
  root: { id: "processors.token.root", defaultMessage: "Project root" },
  rootHelp: {
    id: "processors.token.rootHelp",
    defaultMessage:
      "The processor's trust anchor (YGG_PROCESSOR_ROOT): it refuses a project history with another root, so the server cannot show it a forged one.",
  },
  copy: { id: "processors.token.copy", defaultMessage: "Copy the settings" },
  copied: { id: "processors.token.copied", defaultMessage: "Copied." },
  done: { id: "processors.token.done", defaultMessage: "Done" },
});

const invalidMessage = defineMessage<{ pointer: string; detail: string }>({
  id: "processors.register.invalid",
  defaultMessage: "Not a processor descriptor: {pointer} {detail}",
});

const keptMessage = defineMessage<{ sha256: string }>({
  id: "processors.register.kept",
  defaultMessage:
    "The descriptor file chosen in the setup wizard, kept encrypted on this device (SHA-256 {sha256}…). Choose another file to replace it.",
});

const catalogMessage = defineMessage<{ institution: string; sha256: string }>({
  id: "processors.register.catalog",
  defaultMessage:
    "The descriptor offered by {institution} (SHA-256 {sha256}…), not verified: check it is the file the processor runs with. Choose another file to replace it.",
});

const catalogHereMessage = defineMessage<{ sha256: string }>({
  id: "processors.register.catalogHere",
  defaultMessage:
    "The descriptor offered by this installation (SHA-256 {sha256}…), not verified: check it is the file the processor runs with. Choose another file to replace it.",
});

const runByMessage = defineMessage<{ institution: string; fingerprint: string }>({
  id: "processors.register.runBy",
  defaultMessage:
    "{institution} runs this processor: its public keys are filled in (fingerprint {fingerprint}). It collects its registration by itself, with no token to copy.",
});

const runHereMessage = defineMessage<{ fingerprint: string }>({
  id: "processors.register.runHere",
  defaultMessage:
    "This installation runs this processor: its public keys are filled in (fingerprint {fingerprint}). It collects its registration by itself, with no token to copy.",
});

const collectsMessage = defineMessage<{ institution: string }>({
  id: "processors.register.collects",
  defaultMessage:
    "Registered. The processor {institution} runs collects its registration by itself within a minute: there is nothing to copy.",
});

const collectsHereMessage = defineMessage({
  id: "processors.register.collectsHere",
  defaultMessage:
    "Registered. The processor this installation runs collects its registration by itself within a minute: there is nothing to copy.",
});

/** A short fingerprint of a processor's public keys: SHA-256 of both, 16 hex digits. */
export async function keysFingerprint(keys: PublicKeys): Promise<string> {
  const joined = new Uint8Array([...bytesOf(keys.x25519), ...bytesOf(keys.ed25519)]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
  return (hexOf(digest).slice(0, 16).match(/.{4}/g) ?? []).join(" ");
}

const describedMessage = defineMessage<{ name: string; id: string; version: string }>({
  id: "processors.register.described",
  defaultMessage: "{name} ({id} {version})",
});

const bindingMessage = defineMessage<{ output: string; task: string }>({
  id: "processors.problem.invalidBinding",
  defaultMessage:
    "The entry binds output {output} to task {task}, which the descriptor does not fit.",
});

const missingLabelsMessage = defineMessage<{ output: string; task: string; labels: string }>({
  id: "processors.problem.missingLabels",
  defaultMessage:
    "Output {output} writes labels that task {task} lacks: {labels}. Add them to the task in the project's setup, or bind the output to a task that has them.",
});

const inputBindingMessage = defineMessage<{ input: string; task: string }>({
  id: "processors.problem.invalidInputBinding",
  defaultMessage:
    "The entry binds input {input} to task {task}, which the descriptor does not fit.",
});

const needsMessage = defineMessage<{ input: string; from: string }>({
  id: "processors.register.needs",
  defaultMessage: "Needs: {input}, {from}",
});

const entryMessage = defineMessage<{ id: string; trigger: string; access: string }>({
  id: "processors.register.entryItem",
  defaultMessage: "{id} ({trigger}, {access})",
});

export function inputProblemText(intl: ReturnType<typeof useIntl>, problem: InputProblem): string {
  if (problem.code === "not-json") return intl.formatMessage(messages.notJson);
  if (problem.code === "keys") return intl.formatMessage(messages.badKeys);
  return intl.formatMessage(invalidMessage, { pointer: problem.pointer, detail: problem.detail });
}

export function entryProblemText(intl: ReturnType<typeof useIntl>, problem: EntryProblem): string {
  const plain: Record<
    Exclude<EntryProblem["code"], "invalid-binding" | "missing-labels" | "invalid-input-binding">,
    MessageDescriptor
  > = {
    "not-in-manifest": messages.notInManifest,
    "access-mismatch": messages.accessMismatch,
    "unsupported-trigger": messages.unsupportedTrigger,
  };
  if (problem.code === "invalid-binding") {
    return intl.formatMessage(bindingMessage, { output: problem.output, task: problem.task });
  }
  if (problem.code === "missing-labels") {
    return intl.formatMessage(missingLabelsMessage, {
      output: problem.output,
      task: problem.task,
      labels: intl.formatList(problem.labels),
    });
  }
  if (problem.code === "invalid-input-binding") {
    return intl.formatMessage(inputBindingMessage, { input: problem.input, task: problem.task });
  }
  return intl.formatMessage(plain[problem.code]);
}

/** The project's root, hex: the trust anchor a processor is configured with. */
export function useProjectRoot(projectId: string): string | undefined {
  const keys = useQuery(projectKeysQuery(projectId));
  const log = keys.data?.log;
  return log && log.alert === null ? hex(log.root) : undefined;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The settings a processor's operator needs, shown once after registering or a new token. */
export function TokenNotice({
  processorId,
  token,
  root,
}: {
  processorId: string;
  token: string;
  /** The project's root (hex), the processor's trust anchor. */
  root: string | undefined;
}): ReactNode {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const settings =
    `YGG_PROCESSOR_ID=${processorId}\nYGG_PROCESSOR_TOKEN=${token}\n` +
    (root ? `YGG_PROCESSOR_ROOT=${root}\n` : "");
  return (
    <div className="flex flex-col gap-3" data-guide="processor-token">
      <p className="text-sm">
        <FormattedMessage {...messages.tokenOnce} />
      </p>
      <TextField
        label={intl.formatMessage(messages.registrationId)}
        value={processorId}
        isReadOnly
        data-guide="processor-token-id"
      />
      <TextField
        label={intl.formatMessage(messages.token)}
        value={token}
        isReadOnly
        data-guide="processor-token-value"
      />
      {root && <RootField root={root} />}
      <div className="flex items-center gap-2">
        <Button
          onPress={() =>
            void navigator.clipboard?.writeText(settings).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          <FormattedMessage {...messages.copy} />
        </Button>
        {copied && (
          <span role="status" className="text-sm text-ok-fg">
            <FormattedMessage {...messages.copied} />
          </span>
        )}
      </div>
    </div>
  );
}

/** The project's root as a read-only field, with what it is for. */
export function RootField({ root }: { root: string }): ReactNode {
  const intl = useIntl();
  return (
    <TextField
      label={intl.formatMessage(messages.root)}
      description={intl.formatMessage(messages.rootHelp)}
      value={root}
      isReadOnly
      data-guide="processor-root"
    />
  );
}

export interface RegisterDialogProps {
  projectId: string;
  manifest: Manifest;
  processors: readonly Processor[];
  /** The entry to register, when the dialog opens from it. */
  entryId?: string;
  onClose: () => void;
}

export function RegisterDialog({
  projectId,
  manifest,
  processors,
  entryId,
  onClose,
}: RegisterDialogProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const registeredEntries = new Set(
    processors.filter((p) => p.status === "active").map((p) => p.processor),
  );
  const entries: ManifestProcessor[] = (manifest.processors ?? []).filter(
    (entry) => !registeredEntries.has(entry.id),
  );
  const [text, setText] = useState("");
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [parsed, setParsed] = useState<ParsedDescriptor | InputProblem | null>(null);
  const [keysText, setKeysText] = useState("");
  const [chosen, setChosen] = useState<string | undefined>(entryId ?? entries[0]?.id);
  const [confirmedFull, setConfirmedFull] = useState(false);
  const root = useProjectRoot(projectId);
  const tasks = manifest.tasks ?? [];
  const modalities = manifest.modalities.map((m) => ({ id: m.id, plugin: m.plugin }));
  // The file chosen in the setup wizard for this entry, kept on this device: offered instead of
  // asking for it again, until the admin chooses or edits another.
  const kept = useQuery(keptDescriptorsQuery(projectId));
  const chosenEntry = entries.find((e) => e.id === chosen);
  const offered =
    chosenEntry && kept.data
      ? keptFor(
          kept.data,
          chosenEntry.id,
          (d) => entryProblems(d.descriptor, chosenEntry, tasks, modalities).length === 0,
        )
      : undefined;
  // Else the one descriptor the installation's catalog offers for the entry (`offersFor`: the
  // ones that fit, those named like the entry first): picked in the wizard on another device, or
  // registered again. Its bytes are hashed like a file's. Several left: the admin chooses the file.
  const catalog = useQuery(offeredProcessorsQuery);
  const offers =
    !offered && chosenEntry && catalog.data ? offersFor(chosenEntry, manifest, catalog.data) : [];
  const catalogOffer = offers.length === 1 ? offers[0] : undefined;
  const suggestion: KeptDescriptor | OfferedProcessor | undefined = offered ?? catalogOffer;
  const [fromWizard, setFromWizard] = useState<KeptDescriptor | OfferedProcessor | null>(null);
  const [ownChoice, setOwnChoice] = useState(false);
  useEffect(() => {
    if (ownChoice || !suggestion || suggestion === fromWizard) return;
    setFromWizard(suggestion);
    const offeredBytes = "parsed" in suggestion ? suggestion.parsed.bytes : suggestion.bytes;
    setBytes(offeredBytes);
    setText(new TextDecoder().decode(offeredBytes));
  }, [suggestion, ownChoice, fromWizard]);
  const institution = useInstitution();
  // The processor this installation runs for the entry: its keys come with the catalog entry.
  const installation =
    chosenEntry && catalog.data
      ? installationProcessorFor(chosenEntry, manifest, catalog.data, offered)
      : undefined;
  const [ownKeys, setOwnKeys] = useState(false);
  useEffect(() => {
    if (ownKeys || !installation) return;
    setKeysText(JSON.stringify(installation.keys));
  }, [installation, ownKeys]);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  // The bytes the registration hashes: the chosen file's until the text is edited.
  useEffect(() => {
    const source = bytes ?? (text.trim() ? new TextEncoder().encode(text) : null);
    if (!source) {
      setParsed(null);
      return;
    }
    let live = true;
    void parseDescriptor(source).then((result) => live && setParsed(result));
    return () => {
      live = false;
    };
  }, [bytes, text]);

  const descriptor = parsed && !isProblem(parsed) ? parsed : null;
  const keys: PublicKeys | InputProblem | null = keysText.trim() ? parsePublicKeys(keysText) : null;
  // The keys entered are the installation's (filled in, unchanged): no token goes to anyone.
  const runByInstallation =
    installation !== undefined &&
    keys !== null &&
    !isProblem(keys) &&
    keys.x25519 === installation.keys.x25519 &&
    keys.ed25519 === installation.keys.ed25519;
  useEffect(() => {
    if (!runByInstallation || !installation) {
      setFingerprint(null);
      return;
    }
    let live = true;
    void keysFingerprint(installation.keys).then((f) => live && setFingerprint(f));
    return () => {
      live = false;
    };
  }, [runByInstallation, installation]);
  const entry = entries.find((e) => e.id === chosen);
  const problems =
    descriptor && entry ? entryProblems(descriptor.descriptor, entry, tasks, modalities) : [];
  const full = descriptor?.descriptor.access === "full-project";
  const ready =
    descriptor &&
    keys &&
    !isProblem(keys) &&
    entry &&
    registrationProblems(descriptor.descriptor, entry, tasks, confirmedFull, modalities).length ===
      0;

  const submit = useMutation({
    mutationFn: async () => {
      if (!descriptor || !keys || isProblem(keys) || !entry) throw new Error("not ready");
      const registered = await register(queryClient, projectId, {
        entry,
        tasks,
        modalities,
        descriptor,
        keys,
        confirmedFullProject: confirmedFull,
      });
      // Registered: the device no longer needs to keep that file for this entry.
      await forgetDescriptor(queryClient, projectId, entry.id, descriptor.sha256).catch(
        () => undefined,
      );
      return { ...registered, collects: runByInstallation };
    },
  });

  const pick = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const read = new Uint8Array(await file.arrayBuffer());
    setOwnChoice(true);
    setFromWizard(null);
    setBytes(read);
    setText(new TextDecoder().decode(read));
  };

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} data-guide="register-dialog">
      <Dialog
        title={intl.formatMessage(submit.data ? messages.tokenTitle : messages.title)}
        className="max-w-2xl"
      >
        {submit.data ? (
          <>
            {submit.data.collects ? (
              <p className="text-sm" data-guide="register-collects">
                {institution
                  ? intl.formatMessage(collectsMessage, { institution })
                  : intl.formatMessage(collectsHereMessage)}
              </p>
            ) : (
              <TokenNotice
                processorId={submit.data.processor.id}
                token={submit.data.token}
                root={root}
              />
            )}
            <div className="flex justify-end">
              <Button variant="primary" onPress={onClose} data-guide="processor-token-done">
                <FormattedMessage {...messages.done} />
              </Button>
            </div>
          </>
        ) : entries.length === 0 ? (
          <>
            <p className="text-sm" data-guide="register-no-entry">
              <FormattedMessage {...messages.noEntry} />
            </p>
            <div className="flex justify-end gap-2">
              <Link
                to="/projects/$projectId/setup"
                params={{ projectId }}
                search={{ step: "processors" }}
                className="text-sm underline"
              >
                <FormattedMessage {...messages.openWizard} />
              </Link>
              <Button onPress={onClose}>
                <FormattedMessage {...messages.cancel} />
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-4">
            <FileTrigger
              acceptedFileTypes={["application/json", ".json"]}
              onSelect={(files) => void pick(files)}
            >
              <Button className="self-start" data-guide="register-descriptor-file">
                <FileUp aria-hidden />
                <FormattedMessage {...messages.chooseFile} />
              </Button>
            </FileTrigger>
            <TextArea
              label={intl.formatMessage(messages.descriptor)}
              description={intl.formatMessage(messages.descriptorHelp)}
              value={text}
              onChange={(next) => {
                setOwnChoice(true);
                setFromWizard(null);
                setBytes(null);
                setText(next);
              }}
              rows={6}
              isInvalid={parsed !== null && isProblem(parsed)}
              errorMessage={
                parsed && isProblem(parsed) ? inputProblemText(intl, parsed) : undefined
              }
              data-guide="register-descriptor"
            />
            {fromWizard && descriptor && !("parsed" in fromWizard) && (
              <p className="text-sm text-fg-muted" data-guide="register-kept">
                <FormattedMessage
                  {...keptMessage}
                  values={{ sha256: hexOf(descriptor.sha256).slice(0, 16) }}
                />
              </p>
            )}
            {fromWizard && descriptor && "parsed" in fromWizard && (
              <p className="text-sm text-fg-muted" data-guide="register-catalog">
                {institution
                  ? intl.formatMessage(catalogMessage, {
                      institution,
                      sha256: hexOf(descriptor.sha256).slice(0, 16),
                    })
                  : intl.formatMessage(catalogHereMessage, {
                      sha256: hexOf(descriptor.sha256).slice(0, 16),
                    })}
              </p>
            )}
            {descriptor && (
              <p className="text-sm" data-guide="register-described">
                <FormattedMessage
                  {...describedMessage}
                  values={{
                    name: descriptor.descriptor.name,
                    id: descriptor.descriptor.id,
                    version: descriptor.descriptor.version,
                  }}
                />
                {" · "}
                <FormattedMessage
                  {...(descriptor.descriptor.access === "full-project"
                    ? messages.fullAccess
                    : messages.perJob)}
                />
              </p>
            )}
            <TextArea
              label={intl.formatMessage(messages.keys)}
              description={intl.formatMessage(messages.keysHelp)}
              value={keysText}
              onChange={(next) => {
                setOwnKeys(true);
                setKeysText(next);
              }}
              rows={3}
              isInvalid={keys !== null && isProblem(keys)}
              errorMessage={keys && isProblem(keys) ? inputProblemText(intl, keys) : undefined}
              data-guide="register-keys"
            />
            {runByInstallation && fingerprint && (
              <p className="text-sm text-fg-muted" data-guide="register-run-by">
                {institution
                  ? intl.formatMessage(runByMessage, { institution, fingerprint })
                  : intl.formatMessage(runHereMessage, { fingerprint })}
              </p>
            )}
            <Select
              label={intl.formatMessage(messages.entry)}
              value={chosen ?? null}
              onChange={(key) => setChosen(key === null ? undefined : String(key))}
              isRequired
              data-guide="register-entry"
            >
              {entries.map((e) => (
                <SelectItem key={e.id} id={e.id}>
                  {intl.formatMessage(entryMessage, {
                    id: e.id,
                    trigger: e.trigger,
                    access: e.access,
                  })}
                </SelectItem>
              ))}
            </Select>
            {descriptor && entry && requiredInputs(descriptor.descriptor).length > 0 && (
              <ul className="flex flex-col gap-1 text-sm" data-guide="register-inputs">
                {waitingFor(descriptor.descriptor, entry).map((wait, i) => {
                  const input = requiredInputs(descriptor.descriptor)[i];
                  return (
                    <li key={`${i}-${wait.type}`}>
                      {intl.formatMessage(needsMessage, {
                        input: input?.description ?? input?.id ?? wait.type,
                        from: inputText(intl, manifest, wait),
                      })}
                    </li>
                  );
                })}
              </ul>
            )}
            {descriptor?.descriptor.interaction?.mode === "transcribe" && (
              <p role="note" className="text-sm text-warn-fg" data-guide="register-voice">
                <FormattedMessage {...messages.voice} />
              </p>
            )}
            {full && (
              <Checkbox
                isSelected={confirmedFull}
                onChange={setConfirmedFull}
                data-guide="register-confirm-full"
              >
                <FormattedMessage {...messages.confirmFull} />
              </Checkbox>
            )}
            {root && !runByInstallation && <RootField root={root} />}
            {problems.length > 0 && (
              <ul
                className="flex flex-col gap-1 text-sm text-error-fg"
                data-guide="register-problems"
              >
                {problems.map((problem) => (
                  <li key={JSON.stringify(problem)}>{entryProblemText(intl, problem)}</li>
                ))}
              </ul>
            )}
            {submit.error && (
              <p role="alert" className="text-sm text-error-fg">
                {errorMessage(intl, submit.error)}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onPress={onClose}>
                <FormattedMessage {...messages.cancel} />
              </Button>
              <Button
                variant="primary"
                isDisabled={!ready}
                isPending={submit.isPending}
                onPress={() => submit.mutate()}
                data-guide="register-submit"
              >
                <KeyRound aria-hidden />
                <FormattedMessage {...messages.register} />
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </Modal>
  );
}
