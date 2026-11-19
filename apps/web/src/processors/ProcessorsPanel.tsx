/**
 * A project's processors (spec §10): the manifest's processor entries and their registrations,
 * with the admins' actions on them. Registering signs a `processor` record; a new token replaces
 * the old one at once; revoking stops a processor and cancels its open jobs; removing signs its
 * removal from the log, which for full-project access rotates the project key.
 *
 * Each registration's served descriptor is checked against the record an admin signed for it:
 * a mismatch is shown as an alert, and such a processor cannot run.
 *
 * Each processor shows its place in the chain in one line: the data it reads, its inputs' tasks
 * with the processors that write them (stacked processors, contracts 1.34.0), and what it
 * writes; an automatic one that reads annotations says what it waits for.
 *
 * Below them, the processors the installation's catalog offers, which admins add to the
 * manifest in the setup wizard's Processors step.
 */

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Manifest } from "@yggdrasil/specs";
import { Badge, Button, Dialog, EmptyState, Modal, Select, SelectItem } from "@yggdrasil/ui";
import { Plus, ShieldAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import type { Project } from "../projects/data.ts";
import {
  descriptorCheckQuery,
  jobIdParametersQuery,
  offerProposalRun,
  type Processor,
  type ProcessorProposalRuns,
  processorsQuery,
  proposalRunsQuery,
  removeProcessor,
  revoke,
  rotateToken,
  shareKey,
} from "./api.ts";
import { DescriptorDetails, DetailsDisclosure } from "./CatalogDetails.tsx";
import { offeredProcessorsQuery } from "./catalog.ts";
import { entryProblems, requiredInputs } from "./descriptor.ts";
import { registeredName, useRegisteredNames, useVerifiedDescriptors } from "./names.tsx";
import { AccessBadge, TriggerBadge } from "./ProcessorBadges.tsx";
import { changedParameters, parseParameters, shortHash } from "./proposalRuns.ts";
import {
  entryProblemText,
  RegisterDialog,
  TokenNotice,
  useProjectRoot,
} from "./RegisterDialog.tsx";
import { RunAllDialog, runAllLabel } from "./RunAllDialog.tsx";
import type { Runnable } from "./RunDialog.tsx";
import { ProcessorChain, waitingText } from "./stacking.tsx";
import { chainPendingQuery, waitingFor } from "./trigger.ts";

const messages = defineMessages({
  title: { id: "processors.panel.title", defaultMessage: "Processors" },
  intro: {
    id: "processors.panel.intro",
    defaultMessage:
      "Processors are programs outside the platform that read the inputs of their jobs and write proposals. Each one is enabled by an entry of the manifest and registered with its operator's keys.",
  },
  none: { id: "processors.panel.none", defaultMessage: "No processors are registered." },
  noneNext: {
    id: "processors.panel.noneNext",
    defaultMessage:
      "A processor needs an entry in the manifest (setup, Processors step), then a registration with its descriptor file and its operator's public keys.",
  },
  register: { id: "processors.panel.register", defaultMessage: "Register a processor" },
  registerEntry: { id: "processors.panel.registerEntry", defaultMessage: "Register" },
  awaiting: { id: "processors.panel.awaiting", defaultMessage: "Not registered" },
  active: { id: "processors.panel.active", defaultMessage: "Active" },
  revoked: { id: "processors.panel.revoked", defaultMessage: "Revoked" },
  notInManifest: {
    id: "processors.panel.notInManifest",
    defaultMessage: "No longer in the manifest",
  },
  noKey: {
    id: "processors.panel.noKey",
    defaultMessage: "It holds no key of the current epoch, so its jobs are refused.",
  },
  shareKey: { id: "processors.panel.shareKey", defaultMessage: "Share the project key" },
  newToken: { id: "processors.panel.newToken", defaultMessage: "New token" },
  revoke: { id: "processors.panel.revoke", defaultMessage: "Revoke" },
  remove: { id: "processors.panel.remove", defaultMessage: "Remove" },
  cancel: { id: "processors.panel.cancel", defaultMessage: "Cancel" },
  done: { id: "processors.panel.done", defaultMessage: "Done" },
  newTokenText: {
    id: "processors.panel.newTokenText",
    defaultMessage: "The current token stops working at once; the processor needs the new one.",
  },
  revokeText: {
    id: "processors.panel.revokeText",
    defaultMessage:
      "The processor stops at once and its open jobs are cancelled. Revoking is final: register it again under a new ID to use it again.",
  },
  removeText: {
    id: "processors.panel.removeText",
    defaultMessage:
      "Signs its removal from the project's history, which also revokes it. Its proposals stay.",
  },
  removeFullText: {
    id: "processors.panel.removeFullText",
    defaultMessage:
      "Signs its removal from the project's history and rotates the project key, so it holds no current key. Its proposals stay.",
  },
  loading: { id: "processors.panel.loading", defaultMessage: "Loading the processors…" },
  descriptorMismatch: {
    id: "processors.panel.descriptorMismatch",
    defaultMessage:
      "The descriptor the server shows is not the one an admin signed for this processor. It cannot run; tell an admin.",
  },
  catalogTitle: { id: "processors.catalog.title", defaultMessage: "Offered by this installation" },
  catalogText: {
    id: "processors.catalog.text",
    defaultMessage:
      "Processors this installation offers to its projects. Add one to the manifest in the setup wizard, then register it with its operator's public keys.",
  },
  catalogWizard: {
    id: "processors.catalog.wizard",
    defaultMessage: "Add in the setup wizard",
  },
  descriptorUnverified: {
    id: "processors.panel.descriptorUnverified",
    defaultMessage:
      "Registered without the descriptor file's bytes: what is shown cannot be checked, and it cannot run. An admin can register it again.",
  },
});

const describedMessage = defineMessage<{ name: string; version: string }>({
  id: "processors.panel.described",
  defaultMessage: "{name} {version}",
});
const entryMessage = defineMessage<{ id: string }>({
  id: "processors.panel.entry",
  defaultMessage: "Entry {id}",
});
const titleMessage = defineMessage<{ action: string; name: string }>({
  id: "processors.panel.actionTitle",
  defaultMessage: "{action}: {name}",
});

const runMessages = defineMessages({
  label: { id: "processors.runs.label", defaultMessage: "Proposals offered to readers" },
  help: {
    id: "processors.runs.help",
    defaultMessage:
      "Readers who annotate are offered this run's proposals only; admins, statistics and exports read every run.",
  },
  defaultParameters: {
    id: "processors.runs.defaultParameters",
    defaultMessage: "Default parameters",
  },
});
const runMessage = defineMessage<{ parameters: string; proposals: number }>({
  id: "processors.runs.run",
  defaultMessage: "{parameters} ({proposals, plural, one {# proposal} other {# proposals}})",
});
const firstRunMessage = defineMessage<{ parameters: string; proposals: number }>({
  id: "processors.runs.firstRun",
  defaultMessage:
    "{parameters}, first run ({proposals, plural, one {# proposal} other {# proposals}})",
});

type Action = { kind: "token" | "revoke" | "remove"; processor: Processor };

/** The installation's catalog: what it offers, with a way to add it for admins. */
export function CatalogList({ project, canManage }: { project: Project; canManage: boolean }) {
  const intl = useIntl();
  const offered = useQuery(offeredProcessorsQuery);
  const entries = offered.data ?? [];
  if (entries.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby="processors-catalog"
      data-guide="processors-catalog"
    >
      <h3 id="processors-catalog" className="text-base font-semibold">
        <FormattedMessage {...messages.catalogTitle} />
      </h3>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.catalogText} />
      </p>
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => {
          const { descriptor } = entry.parsed;
          return (
            <Row key={entry.id} guide="processors-catalog-entry">
              <span className="min-w-0 flex-1 font-medium">
                {intl.formatMessage(describedMessage, {
                  name: descriptor.name,
                  version: descriptor.version,
                })}
              </span>
              <AccessBadge access={descriptor.access} />
              {canManage && (
                <Link
                  to="/projects/$projectId/setup"
                  params={{ projectId: project.id }}
                  search={{ step: "processors" }}
                  className="text-sm underline underline-offset-2"
                  data-guide="processors-catalog-wizard"
                >
                  <FormattedMessage {...messages.catalogWizard} />
                </Link>
              )}
              <DetailsDisclosure>
                <DescriptorDetails
                  descriptor={descriptor}
                  sha256={entry.parsed.sha256}
                  image={entry.image}
                  note={entry.note}
                />
              </DetailsDisclosure>
            </Row>
          );
        })}
      </ul>
    </section>
  );
}

function ActionDialog({
  project,
  action,
  onClose,
}: {
  project: Project;
  action: Action;
  onClose: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { processor, kind } = action;
  const run = useMutation({
    mutationFn: async (): Promise<string | null> => {
      if (kind === "token") return rotateToken(queryClient, project.id, processor.id);
      if (kind === "revoke") await revoke(queryClient, project.id, processor.id);
      else await removeProcessor(queryClient, project.id, processor.id);
      return null;
    },
    onSuccess: (token) => {
      if (token === null) onClose();
    },
  });
  const label = {
    token: messages.newToken,
    revoke: messages.revoke,
    remove: messages.remove,
  }[kind];
  const text = {
    token: messages.newTokenText,
    revoke: messages.revokeText,
    remove: processor.access === "full-project" ? messages.removeFullText : messages.removeText,
  }[kind];
  const name = useRegisteredNames(project.id)(processor);
  const root = useProjectRoot(project.id);
  return (
    <Modal
      isOpen
      onOpenChange={(open) => !open && onClose()}
      data-guide={`processor-${kind}-dialog`}
    >
      <Dialog
        title={intl.formatMessage(titleMessage, { action: intl.formatMessage(label), name })}
        role="alertdialog"
      >
        {typeof run.data === "string" ? (
          <>
            <TokenNotice processorId={processor.id} token={run.data} root={root} />
            <div className="flex justify-end">
              <Button variant="primary" onPress={onClose} data-guide="processor-token-done">
                <FormattedMessage {...messages.done} />
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm">
              <FormattedMessage {...text} />
            </p>
            {run.error && (
              <p role="alert" className="text-sm text-error-fg">
                {errorMessage(intl, run.error)}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onPress={onClose}>
                <FormattedMessage {...messages.cancel} />
              </Button>
              <Button
                variant={kind === "token" ? "primary" : "danger"}
                onPress={() => run.mutate()}
                isPending={run.isPending}
                data-guide={`processor-${kind}-confirm`}
              >
                <FormattedMessage {...label} />
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </Modal>
  );
}

/** The select's key of the untagged run (jobs created without a run tag), whose tag is empty. */
const UNTAGGED = "untagged";
const keyOf = (run: string) => run || UNTAGGED;

/**
 * Which of a processor's runs (the parameters it wrote results with) readers are offered the
 * proposals of, for admins; nothing for fewer than two runs. Each run is named by its parameters,
 * opened from its latest job, that differ from the descriptor's defaults.
 */
export function ProposalRuns({
  project,
  runs,
  schema,
}: {
  project: Project;
  runs: ProcessorProposalRuns;
  schema: Readonly<Record<string, unknown>> | undefined;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const opened = useQueries({
    queries: runs.runs.map((run) => ({
      ...jobIdParametersQuery(project.id, run.job ?? ""),
      enabled: run.job !== null,
    })),
  });
  const offer = useMutation({
    mutationFn: (hash: string | null) =>
      offerProposalRun(queryClient, project.id, runs.entry, hash),
  });
  if (runs.runs.length < 2) return null;
  const current = runs.offered ?? runs.default;
  const items = runs.runs.map((run, i) => {
    const text = opened[i]?.data?.text;
    const parameters = text === undefined ? null : parseParameters(text);
    const changed = parameters && changedParameters(schema, parameters);
    const name = !changed
      ? shortHash(run.run) || "–"
      : changed.length > 0
        ? changed.join(" · ")
        : intl.formatMessage(runMessages.defaultParameters);
    const values = { parameters: name, proposals: run.proposals };
    return {
      id: keyOf(run.run),
      name: intl.formatMessage(run.run === runs.default ? firstRunMessage : runMessage, values),
    };
  });
  return (
    <div className="flex basis-full flex-col gap-1" data-guide="processor-proposal-runs">
      <Select
        label={intl.formatMessage(runMessages.label)}
        description={intl.formatMessage(runMessages.help)}
        items={items}
        selectedKey={current === null ? null : keyOf(current)}
        onSelectionChange={(key) => {
          if (typeof key !== "string") return;
          const run = key === UNTAGGED ? "" : key;
          if (run === current) return;
          // The default run is offered as the default, so it follows a change of the default.
          offer.mutate(run === runs.default ? null : run);
        }}
        isDisabled={offer.isPending}
        data-guide="processor-proposal-run"
      >
        {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
      </Select>
      {offer.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, offer.error)}
        </p>
      )}
    </div>
  );
}

function Row({ children, guide }: { children: ReactNode; guide: string }) {
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-line p-3"
      data-guide={guide}
    >
      {children}
    </li>
  );
}

/** The alert of a processor whose served descriptor does not check against its signed record. */
export function DescriptorCheck({
  project,
  processor,
}: {
  project: Project;
  processor: Processor;
}) {
  const check = useQuery(descriptorCheckQuery(project.id, processor));
  const status = check.data?.status;
  if (status !== "mismatch" && status !== "unverified") return null;
  return (
    <p
      role="alert"
      className={`flex basis-full items-center gap-2 text-sm ${status === "mismatch" ? "text-error-fg" : "text-warn-fg"}`}
      data-guide="processor-descriptor-alert"
    >
      <ShieldAlert aria-hidden className="size-4 shrink-0" />
      <FormattedMessage
        {...(status === "mismatch" ? messages.descriptorMismatch : messages.descriptorUnverified)}
      />
    </p>
  );
}

export function ShareKey({ project, processor }: { project: Project; processor: Processor }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const share = useMutation({ mutationFn: () => shareKey(queryClient, project.id, processor.id) });
  return (
    <div className="flex basis-full flex-wrap items-center gap-2 text-sm text-warn-fg">
      <ShieldAlert aria-hidden className="size-4" />
      <FormattedMessage {...messages.noKey} />
      <Button
        onPress={() => share.mutate()}
        isPending={share.isPending}
        data-guide="processor-share-key"
      >
        <FormattedMessage {...messages.shareKey} />
      </Button>
      {share.error && (
        <span role="alert" className="text-error-fg">
          {errorMessage(intl, share.error)}
        </span>
      )}
    </div>
  );
}

const waitsMessage = defineMessage<{ inputs: string }>({
  id: "processors.panel.waits",
  defaultMessage: "Starts by itself on each target once it has {inputs}.",
});

const chainPendingMessage = defineMessage<{ count: number }>({
  id: "processors.chainPending",
  defaultMessage:
    "{count, plural, one {# derived series waits} other {# derived series wait}} for the processors that run on upload. They start when a member allowed to run processors opens the workspace.",
});

export function ProcessorsPanel({
  project,
  manifest,
  catalog = true,
}: {
  project: Project;
  manifest: Manifest | undefined;
  /** Whether to list the installation's catalog (the wizard's step lists it itself). */
  catalog?: boolean;
}) {
  const intl = useIntl();
  const processors = useQuery(processorsQuery(project.id));
  // Derived series whose on-upload processors no member's browser has started yet (§39).
  const chainPending = useQuery(chainPendingQuery(project.id));
  const verifiedDescriptors = useVerifiedDescriptors(project.id);
  const canManage =
    project.status === "active" && !!project.membership?.permissions.includes("processors.manage");
  const proposalRuns = useQuery({ ...proposalRunsQuery(project.id), enabled: canManage });
  const [registering, setRegistering] = useState<{ entryId?: string } | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [runningAll, setRunningAll] = useState<Runnable | null>(null);
  const canRun =
    project.status === "active" && !!project.membership?.permissions.includes("jobs.run");
  const entries = manifest?.processors ?? [];
  const list = processors.data ?? [];
  const active = new Set(list.filter((p) => p.status === "active").map((p) => p.processor));
  const awaiting = entries.filter((entry) => !active.has(entry.id));
  // Each entry's runs show on one registration: the active one, else the latest.
  const runsShownOn = new Map<string, string>();
  for (const p of list) {
    if (p.status === "active" || !active.has(p.processor)) runsShownOn.set(p.processor, p.id);
  }

  return (
    <section className="flex flex-col gap-3" data-guide="processors-panel">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-lg font-semibold">
          <FormattedMessage {...messages.title} />
        </h2>
        {canManage && manifest && (
          <Button onPress={() => setRegistering({})} data-guide="processor-register">
            <Plus aria-hidden />
            <FormattedMessage {...messages.register} />
          </Button>
        )}
      </div>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.intro} />
      </p>
      {(chainPending.data?.length ?? 0) > 0 && (
        <p className="text-sm text-fg-muted" data-guide="processors-chain-pending">
          <FormattedMessage
            {...chainPendingMessage}
            values={{ count: chainPending.data?.length ?? 0 }}
          />
        </p>
      )}
      {processors.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, processors.error)}
        </p>
      )}
      {processors.isPending ? (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.length === 0 && awaiting.length === 0 && (
            <li>
              <EmptyState
                size="compact"
                title={<FormattedMessage {...messages.none} />}
                description={<FormattedMessage {...messages.noneNext} />}
                data-guide="processors-empty"
              />
            </li>
          )}
          {list.map((processor) => {
            const descriptor = verifiedDescriptors.get(processor.id);
            const entry = entries.find((e) => e.id === processor.processor);
            const isActive = processor.status === "active";
            return (
              <Row key={processor.id} guide="processor-row">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium" data-guide="processor-name">
                    {descriptor
                      ? intl.formatMessage(describedMessage, {
                          name: descriptor.name,
                          version: descriptor.version,
                        })
                      : registeredName(intl, verifiedDescriptors, processor)}
                  </span>
                  <span className="font-mono text-xs text-fg-muted">
                    {intl.formatMessage(entryMessage, { id: processor.processor })} · {processor.id}
                  </span>
                </div>
                <AccessBadge access={processor.access} />
                {entry ? (
                  <TriggerBadge trigger={entry.trigger} />
                ) : (
                  isActive && (
                    <Badge tone="warn">{intl.formatMessage(messages.notInManifest)}</Badge>
                  )
                )}
                <Badge tone={isActive ? "ok" : "neutral"} data-guide="processor-status">
                  {intl.formatMessage(isActive ? messages.active : messages.revoked)}
                </Badge>
                {canRun &&
                  isActive &&
                  entry &&
                  descriptor?.triggers.includes("manual") &&
                  (processor.access === "per-job" || processor.holdsKey) && (
                    <Button
                      onPress={() => setRunningAll({ processor, descriptor })}
                      data-guide="processor-run-all"
                    >
                      {runAllLabel(intl, descriptor)}
                    </Button>
                  )}
                {canManage && isActive && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onPress={() => setAction({ kind: "token", processor })}
                      data-guide="processor-new-token"
                    >
                      <FormattedMessage {...messages.newToken} />
                    </Button>
                    <Button
                      onPress={() => setAction({ kind: "revoke", processor })}
                      data-guide="processor-revoke"
                    >
                      <FormattedMessage {...messages.revoke} />
                    </Button>
                    <Button
                      variant="danger"
                      onPress={() => setAction({ kind: "remove", processor })}
                      data-guide="processor-remove"
                    >
                      <FormattedMessage {...messages.remove} />
                    </Button>
                  </div>
                )}
                {descriptor && manifest && (
                  <ProcessorChain
                    manifest={manifest}
                    processor={processor}
                    descriptor={descriptor}
                    processors={list}
                    verified={verifiedDescriptors}
                  />
                )}
                {isActive &&
                  descriptor &&
                  entry?.trigger === "on-upload" &&
                  requiredInputs(descriptor).length > 0 && (
                    <p className="basis-full text-sm text-fg-muted" data-guide="processor-waits">
                      {intl.formatMessage(waitsMessage, {
                        inputs: waitingText(intl, manifest, waitingFor(descriptor, entry)),
                      })}
                    </p>
                  )}
                {isActive &&
                  descriptor &&
                  manifest &&
                  // A manifest published since the registration can drop labels it writes.
                  entryProblems(descriptor, entry, manifest.tasks)
                    .filter((problem) => problem.code === "missing-labels")
                    .map((problem) => (
                      <p
                        key={problem.output}
                        className="basis-full text-sm text-warn-fg"
                        data-guide="processor-missing-labels"
                      >
                        {entryProblemText(intl, problem)}
                      </p>
                    ))}
                {isActive && <DescriptorCheck project={project} processor={processor} />}
                {runsShownOn.get(processor.processor) === processor.id &&
                  proposalRuns.data
                    ?.filter((runs) => runs.entry === processor.processor && runs.runs.length >= 2)
                    .map((runs) => (
                      <ProposalRuns
                        key={runs.entry}
                        project={project}
                        runs={runs}
                        schema={descriptor?.parameters}
                      />
                    ))}
                {canManage &&
                  isActive &&
                  processor.access === "full-project" &&
                  !processor.holdsKey && <ShareKey project={project} processor={processor} />}
              </Row>
            );
          })}
          {awaiting.map((entry) => (
            <Row key={`entry-${entry.id}`} guide="processor-entry">
              <span className="min-w-0 flex-1 font-mono text-sm">
                {intl.formatMessage(entryMessage, { id: entry.id })}
              </span>
              <AccessBadge access={entry.access} />
              <TriggerBadge trigger={entry.trigger} />
              <Badge tone="warn">{intl.formatMessage(messages.awaiting)}</Badge>
              {canManage && manifest && (
                <Button
                  onPress={() => setRegistering({ entryId: entry.id })}
                  data-guide="processor-entry-register"
                >
                  <FormattedMessage {...messages.registerEntry} />
                </Button>
              )}
            </Row>
          ))}
        </ul>
      )}
      {catalog && <CatalogList project={project} canManage={canManage} />}
      {registering && manifest && (
        <RegisterDialog
          projectId={project.id}
          manifest={manifest}
          processors={list}
          entryId={registering.entryId}
          onClose={() => setRegistering(null)}
        />
      )}
      {action && <ActionDialog project={project} action={action} onClose={() => setAction(null)} />}
      {runningAll && (
        <RunAllDialog
          project={project}
          processor={runningAll.processor}
          descriptor={runningAll.descriptor}
          onClose={() => setRunningAll(null)}
        />
      )}
    </section>
  );
}
