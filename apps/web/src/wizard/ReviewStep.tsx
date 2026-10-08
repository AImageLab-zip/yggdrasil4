/**
 * Step 9, review and publish (spec §11 step 9): a summary, the problems left in the draft with
 * the steps that fix them, the manifest JSON, and publishing: the worker signs a `manifest` record
 * over the exact UTF-8 bytes of the draft. Afterwards the step shows the published version and
 * whether the project is active yet.
 *
 * A draft of the next version (WP-16b) also shows its changes from the published version, and
 * publishing it first counts the uses of the options, levels, labels and clinical form fields it
 * removes (rule 6): while annotations or patients' forms use any, nothing is sent and a dialog
 * lists the counts.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Name } from "@yggdrasil/specs";
import { Badge, type BadgeTone, Button, Dialog, Modal } from "@yggdrasil/ui";
import { Send } from "lucide-react";
import { useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { ApiError } from "../api/client.ts";
import { registry } from "../plugins.ts";
import { sitesQuery } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import { type Change, configItems, hasChanges, type ItemChange, manifestDiff } from "./diff.ts";
import { useText } from "./items.tsx";
import { blocksPublishing, type DraftProblem, parseManifest, stepOf } from "./manifest.ts";
import { countUses, removedReferences, type Uses, usesProblems } from "./orphans.ts";
import { ProblemList } from "./ProblemList.tsx";
import { Failure, Notice, Section, stepMessages, type WizardState } from "./parts.tsx";
import { publish } from "./setup.ts";
import { STEPS } from "./steps.ts";

const messages = defineMessages({
  summaryTitle: { id: "wizard.review.summaryTitle", defaultMessage: "Summary" },
  title: { id: "wizard.review.title", defaultMessage: "Title" },
  sites: { id: "wizard.review.sites", defaultMessage: "Sites" },
  retention: { id: "wizard.review.retention", defaultMessage: "Retention" },
  ethics: { id: "wizard.review.ethics", defaultMessage: "Ethics approval" },
  declarations: { id: "wizard.review.declarations", defaultMessage: "Declarations" },
  key: { id: "wizard.review.key", defaultMessage: "Project key" },
  admins: { id: "wizard.review.admins", defaultMessage: "Admins" },
  content: { id: "wizard.review.content", defaultMessage: "Manifest" },
  text: { id: "wizard.review.text", defaultMessage: "Names and guidelines" },
  plaintext: { id: "wizard.review.plaintext", defaultMessage: "Plaintext" },
  none: { id: "wizard.review.none", defaultMessage: "None" },
  recorded: { id: "wizard.review.recorded", defaultMessage: "Recorded" },
  missing: { id: "wizard.review.missing", defaultMessage: "Missing" },
  encrypted: { id: "wizard.review.encrypted", defaultMessage: "Encrypted" },
  problemsTitle: { id: "wizard.review.problemsTitle", defaultMessage: "Problems" },
  noProblems: {
    id: "wizard.review.noProblems",
    defaultMessage: "The draft passes the checks this app runs. The server checks it again.",
  },
  jsonTitle: { id: "wizard.review.jsonTitle", defaultMessage: "Manifest JSON" },
  jsonText: {
    id: "wizard.review.jsonText",
    defaultMessage:
      "Published exactly as shown, as plaintext: the server and processors read it to route work. Export it as a reusable template.",
  },
  jsonEncrypted: {
    id: "wizard.review.jsonEncrypted",
    defaultMessage:
      "Published as shown, except that names and guidelines are encrypted with the project key first (step Basics). The server and processors read the rest to route work. Export the draft as a reusable template.",
  },
  publishTitle: { id: "wizard.review.publishTitle", defaultMessage: "Publish" },
  keyFirst: {
    id: "wizard.review.keyFirst",
    defaultMessage: "Record the declarations and create the project key first.",
  },
  fixFirst: {
    id: "wizard.review.fixFirst",
    defaultMessage: "Fix the problems above first.",
  },
  activeNow: {
    id: "wizard.review.activeNow",
    defaultMessage: "The project is active: members with the key can use it.",
  },
  waiting: {
    id: "wizard.review.waiting",
    defaultMessage:
      "The project becomes active once two admins hold its key. Invite a second admin in the members step.",
  },
  toMembers: { id: "wizard.review.toMembers", defaultMessage: "Go to members" },
  unchanged: {
    id: "wizard.review.unchanged",
    defaultMessage: "The draft does not change the published version yet.",
  },
  checking: {
    id: "wizard.review.checking",
    defaultMessage: "Counting the annotations that use removed options, levels and labels…",
  },
  blockedTitle: { id: "wizard.review.blockedTitle", defaultMessage: "Removal blocked" },
  blockedText: {
    id: "wizard.review.blockedText",
    defaultMessage:
      "Annotations or patients' clinical forms use what the draft removes or changes below. Keep it in the manifest; nothing was published.",
  },
  close: { id: "wizard.review.close", defaultMessage: "Close" },
  noChanges: { id: "wizard.review.noChanges", defaultMessage: "No changes yet." },
  modalities: { id: "wizard.review.modalities", defaultMessage: "Modalities" },
  tasks: { id: "wizard.review.tasks", defaultMessage: "Tasks" },
  settings: { id: "wizard.review.settings", defaultMessage: "Settings" },
  alsoChanged: { id: "wizard.review.alsoChanged", defaultMessage: "Also changed" },
  toProject: { id: "wizard.review.toProject", defaultMessage: "Open the project" },
});

const publishMessage = defineMessage<{ version: number }>({
  id: "wizard.review.publish",
  defaultMessage: "Publish version {version}",
});

const publishedMessage = defineMessage<{ version: number }>({
  id: "wizard.review.published",
  defaultMessage: "Version {version} of the manifest is published and signed.",
});

const changesTitleMessage = defineMessage<{ version: number }>({
  id: "wizard.review.changesTitle",
  defaultMessage: "Changes from version {version}",
});

const itemMessage = defineMessage<{ name: string; id: string }>({
  id: "wizard.review.item",
  defaultMessage: "{name} ({id})",
});

const reorderedMessage = defineMessage<{ list: string }>({
  id: "wizard.review.reordered",
  defaultMessage: "{list}: order changed",
});

const itemUsesMessage = defineMessage<{ name: string; id: string; count: number }>({
  id: "wizard.review.itemUses",
  defaultMessage:
    "{name} ({id}): {count, plural, one {used by # annotation} other {used by # annotations}}",
});

const unreadableUsesMessage = defineMessage<{ count: number }>({
  id: "wizard.review.unreadableUses",
  defaultMessage:
    "{count, plural, one {# annotation could not be read} other {# annotations could not be read}} and might use them",
});

const formItemUsesMessage = defineMessage<{ name: string; id: string; count: number }>({
  id: "wizard.review.formItemUses",
  defaultMessage:
    "{name} ({id}): {count, plural, one {answered by # patient} other {answered by # patients}}",
});

const fieldUsesMessage = defineMessage<{ count: number }>({
  id: "wizard.review.fieldUses",
  defaultMessage:
    "{count, plural, one {Answered by # patient} other {Answered by # patients}}: the field cannot be removed or change its type",
});

const unknownUsesMessage = defineMessage<{ type: string; count: number }>({
  id: "wizard.review.unknownUses",
  defaultMessage:
    "This app cannot read the type {type}; {count, plural, one {# annotation uses} other {# annotations use}} the task, so its configuration cannot change",
});

const formUnknownUsesMessage = defineMessage<{ type: string; count: number }>({
  id: "wizard.review.formUnknownUses",
  defaultMessage:
    "This app cannot read the type {type}; {count, plural, one {# patient answered} other {# patients answered}} the field, so its configuration cannot change",
});

const formUnreadableUsesMessage = defineMessage<{ count: number }>({
  id: "wizard.review.formUnreadableUses",
  defaultMessage:
    "{count, plural, one {# patient's clinical form could not be read} other {# patients' clinical forms could not be read}} and might use them",
});

const changeMessages: Readonly<Record<Change, MessageDescriptor>> = defineMessages({
  added: { id: "wizard.review.change.added", defaultMessage: "Added" },
  removed: { id: "wizard.review.change.removed", defaultMessage: "Removed" },
  changed: { id: "wizard.review.change.changed", defaultMessage: "Changed" },
});

const changeTones: Readonly<Record<Change, BadgeTone>> = {
  added: "ok",
  removed: "error",
  changed: "warn",
};

const retentionMessage = defineMessage<{ months: number }>({
  id: "wizard.review.months",
  defaultMessage: "{months, plural, one {# month} other {# months}}",
});

const contentMessage = defineMessage<{ modalities: number; tasks: number }>({
  id: "wizard.review.counts",
  defaultMessage:
    "{modalities, plural, one {# modality} other {# modalities}}, {tasks, plural, one {# task} other {# tasks}}",
});

const keyMessage = defineMessage<{ epoch: number }>({
  id: "wizard.review.epoch",
  defaultMessage: "{epoch, plural, =0 {Not created} other {Epoch #}}",
});

const stepProblemsMessage = defineMessage<{ step: string; count: number }>({
  id: "wizard.review.stepProblems",
  defaultMessage: "{step}: {count, plural, one {# problem} other {# problems}}",
});

function Summary({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const { project } = wizard;
  const sites = useQuery(sitesQuery(project.id));
  const members = useQuery(membersQuery(project.id));
  const manifest = parseManifest(wizard.text);
  const settings = (manifest?.settings ?? {}) as Record<string, unknown>;
  const count = (key: string) =>
    Array.isArray(manifest?.[key]) ? (manifest[key] as []).length : 0;
  const admins = (members.data ?? []).filter((m) => m.role === "admin" && m.state === "active");
  const rows: [string, string][] = [
    [intl.formatMessage(messages.title), project.title],
    [
      intl.formatMessage(messages.sites),
      sites.data?.length
        ? sites.data.map((site) => site.name).join(", ")
        : intl.formatMessage(messages.none),
    ],
    [
      intl.formatMessage(messages.retention),
      typeof settings.retentionMonths === "number"
        ? intl.formatMessage(retentionMessage, { months: settings.retentionMonths })
        : intl.formatMessage(messages.none),
    ],
    [
      intl.formatMessage(messages.ethics),
      typeof settings.ethicsReference === "string"
        ? settings.ethicsReference
        : intl.formatMessage(settings.ethicsReference ? messages.encrypted : messages.none),
    ],
    [
      intl.formatMessage(messages.declarations),
      intl.formatMessage(wizard.declared ? messages.recorded : messages.missing),
    ],
    [intl.formatMessage(messages.key), intl.formatMessage(keyMessage, { epoch: project.epoch })],
    [
      intl.formatMessage(messages.admins),
      admins.length ? admins.map((m) => m.email).join(", ") : intl.formatMessage(messages.none),
    ],
    [
      intl.formatMessage(messages.text),
      intl.formatMessage(wizard.encryptText ? messages.encrypted : messages.plaintext),
    ],
    [
      intl.formatMessage(messages.content),
      intl.formatMessage(contentMessage, {
        modalities: count("modalities"),
        tasks: count("tasks"),
      }),
    ],
  ];
  return (
    <Section title={intl.formatMessage(messages.summaryTitle)} guide="wizard-summary">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-fg-muted">{term}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function ChangeList({
  changes,
}: {
  changes: readonly (ItemChange & { readonly items?: readonly ItemChange[] })[];
}) {
  const intl = useIntl();
  const text = useText();
  return (
    <ul className="flex flex-col gap-1">
      {changes.map((change) => (
        <li key={`${change.change} ${change.id}`} className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={changeTones[change.change]}>
              {intl.formatMessage(changeMessages[change.change])}
            </Badge>
            <span>
              {intl.formatMessage(itemMessage, {
                name: (change.name === undefined ? "" : text(change.name)) || change.id,
                id: change.id,
              })}
            </span>
          </span>
          {change.items && change.items.length > 0 && (
            <div className="ps-6">
              <ChangeList changes={change.items} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What the draft changes in the published version. */
function Changes({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const diff = manifestDiff(wizard.base ?? "", wizard.text);
  const lists = [
    { key: "modalities", title: intl.formatMessage(messages.modalities), changes: diff.modalities },
    { key: "tasks", title: intl.formatMessage(messages.tasks), changes: diff.tasks },
  ] as const;
  const otherNames: Readonly<Record<string, string>> = {
    settings: intl.formatMessage(messages.settings),
    structure: intl.formatMessage(stepMessages.structure),
    processors: intl.formatMessage(stepMessages.processors),
    guides: intl.formatMessage(stepMessages.guides),
  };
  const empty =
    diff.modalities.length + diff.tasks.length + diff.other.length + diff.reordered.length === 0;
  return (
    <Section
      title={intl.formatMessage(changesTitleMessage, {
        version: wizard.project.manifestVersion ?? 0,
      })}
      guide="wizard-changes"
    >
      {empty ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noChanges} />
        </p>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {lists.map(
            ({ key, title, changes }) =>
              (changes.length > 0 || diff.reordered.includes(key)) && (
                <div key={key} className="flex flex-col gap-1" data-guide={`changes-${key}`}>
                  <h4 className="font-medium">{title}</h4>
                  <ChangeList changes={changes} />
                  {diff.reordered.includes(key) && (
                    <p className="text-fg-muted">
                      {intl.formatMessage(reorderedMessage, { list: title })}
                    </p>
                  )}
                </div>
              ),
          )}
          {diff.other.length > 0 && (
            <p data-guide="changes-other">
              <span className="font-medium">
                <FormattedMessage {...messages.alsoChanged} />
              </span>{" "}
              {diff.other.map((key) => otherNames[key] ?? key).join(", ")}
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

function Problems({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  // Refusals of an earlier attempt are listed with the publish button.
  const problems = wizard.problems.filter(blocksPublishing);
  const byStep = STEPS.map((step) => ({
    step,
    count: problems.filter((problem) => stepOf(problem.pointer) === step).length,
  })).filter(({ step, count }) => count > 0 && step !== "review");
  return (
    <Section title={intl.formatMessage(messages.problemsTitle)} guide="wizard-problems">
      {problems.length === 0 ? (
        <Notice tone="ok">
          <FormattedMessage {...messages.noProblems} />
        </Notice>
      ) : (
        <>
          {byStep.length > 0 && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {byStep.map(({ step, count }) => (
                <li key={step}>
                  <Link
                    to="/projects/$projectId/setup"
                    params={{ projectId: wizard.project.id }}
                    search={{ step }}
                    className="rounded-control underline outline-none focus-visible:focus-ring"
                  >
                    {intl.formatMessage(stepProblemsMessage, {
                      step: intl.formatMessage(stepMessages[step]),
                      count,
                    })}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <ProblemList problems={problems} />
        </>
      )}
    </Section>
  );
}

/** The server's refusal of a manifest, as draft problems. */
function serverProblems(error: unknown): DraftProblem[] {
  if (!(error instanceof ApiError) || error.slug !== "manifest-invalid") return [];
  return error.errors.map((problem) => ({
    pointer: problem.pointer.replace(/^\/manifest/, ""),
    code: problem.code,
    source: "server",
    detail: problem.detail,
  }));
}

/** What publishing did: published, or refused before sending because of removals in use. */
type Outcome = { readonly published: true } | { readonly blocked: readonly Uses[] };

/** The removals that annotations still use, with their counts. */
function BlockedDialog({
  wizard,
  blocked,
  close,
}: {
  wizard: WizardState;
  blocked: readonly Uses[];
  close: () => void;
}) {
  const intl = useIntl();
  const text = useText();
  const published = parseManifest(wizard.base ?? "");
  const tasks = Array.isArray(published?.tasks)
    ? (published.tasks as Record<string, unknown>[])
    : [];
  const structure = published?.structure as { clinicalForm?: unknown } | undefined;
  const fields = Array.isArray(structure?.clinicalForm)
    ? (structure.clinicalForm as Record<string, unknown>[])
    : [];
  return (
    <Modal isOpen onOpenChange={(open) => !open && close()} data-guide="orphan-dialog">
      <Dialog title={intl.formatMessage(messages.blockedTitle)} role="alertdialog">
        <p className="text-sm">
          <FormattedMessage {...messages.blockedText} />
        </p>
        <ul className="flex flex-col gap-2 text-sm" data-guide="orphan-uses">
          {blocked.map(({ removal, counts, total, unreadable }) => {
            const field = removal.holder === "field";
            const holder = (field ? fields : tasks).find((t) => t.id === removal.id);
            const items = configItems(holder?.config);
            const holderName = holder?.name === undefined ? "" : text(holder.name as Name);
            const values = { type: removal.type, count: total };
            return (
              <li key={`${removal.holder} ${removal.id}`} className="flex flex-col gap-1">
                <span className="font-medium">{holderName || removal.id}</span>
                <ul className="flex flex-col gap-0.5 ps-4">
                  {[...counts].map(([id, count]) => {
                    const name = items.get(id)?.name;
                    return (
                      <li key={id}>
                        {intl.formatMessage(field ? formItemUsesMessage : itemUsesMessage, {
                          name: (name === undefined ? "" : text(name as Name)) || id,
                          id,
                          count,
                        })}
                      </li>
                    );
                  })}
                  {total > 0 && (
                    <li>
                      {removal.kind === "unknown"
                        ? intl.formatMessage(
                            field ? formUnknownUsesMessage : unknownUsesMessage,
                            values,
                          )
                        : intl.formatMessage(fieldUsesMessage, { count: total })}
                    </li>
                  )}
                  {unreadable > 0 && (
                    <li>
                      {intl.formatMessage(
                        field ? formUnreadableUsesMessage : unreadableUsesMessage,
                        { count: unreadable },
                      )}
                    </li>
                  )}
                </ul>
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end">
          <Button variant="primary" onPress={close} autoFocus>
            <FormattedMessage {...messages.close} />
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

function Publish({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { project } = wizard;
  const version = (project.manifestVersion ?? 0) + 1;
  const [blocked, setBlocked] = useState<readonly Uses[] | null>(null);
  const send = useMutation({
    mutationFn: async (): Promise<Outcome> => {
      if (wizard.base !== undefined) {
        // Rule 6 for what only clients can read: options, levels, labels and form fields in use.
        const removals = removedReferences(wizard.base, wizard.text, registry);
        const uses = await countUses(queryClient, project.id, removals, registry);
        if (uses.length > 0) return { blocked: uses };
      }
      await publish(queryClient, project.id, wizard.text, version, wizard.encryptText);
      return { published: true };
    },
    onSuccess: (outcome) => {
      if ("blocked" in outcome) {
        wizard.refuse(usesProblems(outcome.blocked));
        setBlocked(outcome.blocked);
      }
    },
    onError: (error) => wizard.refuse(serverProblems(error)),
  });
  const refused = wizard.problems.filter((problem) => !blocksPublishing(problem));
  const blocking = wizard.problems.filter(blocksPublishing);
  // The declarations come before the first version; later versions only need the key.
  const ready = (wizard.published || wizard.declared) && project.epoch > 0;
  const unchanged =
    wizard.editing && wizard.base !== undefined && !hasChanges(wizard.base, wizard.text);
  return (
    <Section title={intl.formatMessage(messages.publishTitle)} guide="wizard-publish">
      {wizard.readOnly ? (
        <Notice tone="ok" guide="manifest-published">
          <FormattedMessage
            {...publishedMessage}
            values={{ version: project.manifestVersion ?? 0 }}
          />
        </Notice>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {!ready && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.keyFirst} />
            </p>
          )}
          {ready && blocking.length > 0 && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.fixFirst} />
            </p>
          )}
          {unchanged && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.unchanged} />
            </p>
          )}
          {refused.length > 0 ? (
            <ProblemList problems={refused} />
          ) : (
            send.error && serverProblems(send.error).length === 0 && <Failure error={send.error} />
          )}
          {send.isPending && wizard.base !== undefined && (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.checking} />
            </p>
          )}
          <Button
            variant="primary"
            isDisabled={!ready || blocking.length > 0 || unchanged}
            isPending={send.isPending}
            onPress={() => send.mutate()}
            data-guide="manifest-publish"
          >
            <Send aria-hidden />
            {intl.formatMessage(publishMessage, { version })}
          </Button>
        </div>
      )}
      {blocked && (
        <BlockedDialog wizard={wizard} blocked={blocked} close={() => setBlocked(null)} />
      )}
      {wizard.readOnly &&
        (project.status === "active" ? (
          <div className="flex flex-col items-start gap-2">
            <Notice tone="ok" guide="project-active">
              <FormattedMessage {...messages.activeNow} />
            </Notice>
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="rounded-control text-sm underline outline-none focus-visible:focus-ring"
            >
              <FormattedMessage {...messages.toProject} />
            </Link>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <Notice tone="warn" guide="project-waiting">
              <FormattedMessage {...messages.waiting} />
            </Notice>
            <Link
              to="/projects/$projectId/setup"
              params={{ projectId: project.id }}
              search={{ step: "members" }}
              className="rounded-control text-sm underline outline-none focus-visible:focus-ring"
            >
              <FormattedMessage {...messages.toMembers} />
            </Link>
          </div>
        ))}
    </Section>
  );
}

export function ReviewStep({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-4">
      <Summary wizard={wizard} />
      {wizard.editing && wizard.base !== undefined && <Changes wizard={wizard} />}
      {!wizard.readOnly && <Problems wizard={wizard} />}
      <Section title={intl.formatMessage(messages.jsonTitle)} guide="wizard-json">
        <p className="text-sm text-fg-muted">
          <FormattedMessage
            {...(wizard.encryptText && !wizard.readOnly
              ? messages.jsonEncrypted
              : messages.jsonText)}
          />
        </p>
        <pre
          className="max-h-96 overflow-auto rounded-control border border-line bg-subtle p-3 font-mono text-xs"
          data-guide="manifest-json"
          // A scrollable region must be reachable by keyboard.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable content
          tabIndex={0}
        >
          {wizard.exact}
        </pre>
      </Section>
      <Publish wizard={wizard} />
    </div>
  );
}
