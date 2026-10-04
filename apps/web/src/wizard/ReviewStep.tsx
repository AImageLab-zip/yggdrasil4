/**
 * Step 9, review and publish (spec §11 step 9): a summary, the problems left in the draft with
 * the steps that fix them, the manifest JSON, and publishing: the worker signs a `manifest` record
 * over the exact UTF-8 bytes of the draft. Afterwards the step shows the published version and
 * whether the project is active yet.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@yggdrasil/ui";
import { Send } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { sitesQuery } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import { type DraftProblem, parseManifest, stepOf } from "./manifest.ts";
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

function Problems({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const byStep = STEPS.map((step) => ({
    step,
    count: wizard.problems.filter((problem) => stepOf(problem.pointer) === step).length,
  })).filter(({ step, count }) => count > 0 && step !== "review");
  return (
    <Section title={intl.formatMessage(messages.problemsTitle)} guide="wizard-problems">
      {wizard.problems.length === 0 ? (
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
          <ProblemList problems={wizard.problems} />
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

function Publish({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { project } = wizard;
  const version = (project.manifestVersion ?? 0) + 1;
  const send = useMutation({
    mutationFn: () => publish(queryClient, project.id, wizard.text, version, wizard.encryptText),
  });
  const refused = serverProblems(send.error);
  const ready = wizard.declared && project.epoch > 0;
  return (
    <Section title={intl.formatMessage(messages.publishTitle)} guide="wizard-publish">
      {wizard.published ? (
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
          {ready && wizard.problems.length > 0 && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.fixFirst} />
            </p>
          )}
          {refused.length > 0 ? <ProblemList problems={refused} /> : <Failure error={send.error} />}
          <Button
            variant="primary"
            isDisabled={!ready || wizard.problems.length > 0}
            isPending={send.isPending}
            onPress={() => send.mutate()}
          >
            <Send aria-hidden />
            {intl.formatMessage(publishMessage, { version })}
          </Button>
        </div>
      )}
      {wizard.published &&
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
      {!wizard.published && <Problems wizard={wizard} />}
      <Section title={intl.formatMessage(messages.jsonTitle)} guide="wizard-json">
        <p className="text-sm text-fg-muted">
          <FormattedMessage
            {...(wizard.encryptText && !wizard.published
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
