/**
 * The project setup wizard (spec §11): a project admin turns a project shell into an active
 * project with a signed first manifest. Each step edits one part of the project or of the
 * manifest draft, which the crypto worker keeps encrypted until it is published
 * (`wizard/draft.ts`). The current step is the `step` search parameter.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Badge, buttonClasses, cn } from "@yggdrasil/ui";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useMemo } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { type Project, projectQuery } from "../projects/data.ts";
import { StatusBadge } from "../projects/ProjectBadges.tsx";
import { toasts } from "../toasts.ts";
import { BasicsStep } from "../wizard/BasicsStep.tsx";
import { draftQuery, saveDraft } from "../wizard/draft.ts";
import { KeysStep } from "../wizard/KeysStep.tsx";
import { MembersStep } from "../wizard/MembersStep.tsx";
import { ModalitiesStep } from "../wizard/ModalitiesStep.tsx";
import { checkManifest, emptyManifest, stepOf } from "../wizard/manifest.ts";
import { PlaceholderStep } from "../wizard/PlaceholderStep.tsx";
import { Failure, stepMessages, type WizardState } from "../wizard/parts.tsx";
import { ReviewStep } from "../wizard/ReviewStep.tsx";
import { StructureStep } from "../wizard/StructureStep.tsx";
import { declarationsQuery, manifestQuery } from "../wizard/setup.ts";
import { PLACEHOLDER_STEPS, STEPS, type StepId } from "../wizard/steps.ts";
import { TasksStep } from "../wizard/TasksStep.tsx";
import { TemplateActions } from "../wizard/TemplateActions.tsx";
import { hasEncryptedText, openedManifestQuery } from "../wizard/text.ts";

const route = getRouteApi("/app/keys/projects/$projectId/setup");

const messages = defineMessages({
  back: { id: "projectSetup.back", defaultMessage: "Back to the project" },
  loading: { id: "projectSetup.loading", defaultMessage: "Loading the project…" },
  notFound: {
    id: "projectSetup.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
  notAdmin: {
    id: "projectSetup.notAdmin",
    defaultMessage: "Only the project's admins set it up.",
  },
  steps: { id: "projectSetup.steps", defaultMessage: "Setup steps" },
  later: { id: "projectSetup.later", defaultMessage: "Later" },
  done: { id: "projectSetup.done", defaultMessage: "Done" },
  previous: { id: "projectSetup.previous", defaultMessage: "Previous" },
  next: { id: "projectSetup.next", defaultMessage: "Next" },
  saveFailed: { id: "projectSetup.saveFailed", defaultMessage: "The draft was not saved" },
  intro: {
    id: "projectSetup.intro",
    defaultMessage:
      "Your draft is saved encrypted in this browser as you go. Publishing signs it as version 1 of the project's manifest.",
  },
});

const titleMessage = defineMessage<{ title: string }>({
  id: "projectSetup.title",
  defaultMessage: "Set up {title}",
});

const problemsMessage = defineMessage<{ count: number }>({
  id: "projectSetup.problems",
  defaultMessage: "{count, plural, one {# problem} other {# problems}}",
});

const stepNumberMessage = defineMessage<{ number: number; name: string }>({
  id: "projectSetup.stepNumber",
  defaultMessage: "{number}. {name}",
});

/** Whether a step's own work is finished. */
function isDone(step: StepId, wizard: WizardState): boolean {
  if (step === "keys") return wizard.declared && wizard.project.epoch > 0;
  if (step === "members") return wizard.project.status === "active";
  if (step === "review") return wizard.published;
  return false;
}

function StepNav({ wizard, current }: { wizard: WizardState; current: StepId }) {
  const intl = useIntl();
  return (
    <nav aria-label={intl.formatMessage(messages.steps)} className="md:w-60 md:shrink-0">
      <ol className="flex flex-col gap-0.5" data-guide="wizard-steps">
        {STEPS.map((step, index) => {
          const problems = wizard.published
            ? 0
            : wizard.problems.filter((p) => stepOf(p.pointer) === step).length;
          return (
            <li key={step}>
              <Link
                to="/projects/$projectId/setup"
                params={{ projectId: wizard.project.id }}
                search={{ step }}
                aria-current={step === current ? "step" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-control px-2 py-1.5 text-sm outline-none hover:bg-subtle focus-visible:focus-ring",
                  step === current && "bg-subtle font-medium",
                )}
                data-guide={`wizard-step-${step}`}
              >
                <span className="flex-1">
                  {intl.formatMessage(stepNumberMessage, {
                    number: index + 1,
                    name: intl.formatMessage(stepMessages[step]),
                  })}
                </span>
                {isDone(step, wizard) && (
                  <Check
                    aria-label={intl.formatMessage(messages.done)}
                    className="size-4 text-ok-fg"
                  />
                )}
                {problems > 0 && step !== "review" && (
                  <Badge tone="error">
                    {intl.formatMessage(problemsMessage, { count: problems })}
                  </Badge>
                )}
                {problems === 0 && PLACEHOLDER_STEPS.has(step) && (
                  <Badge>{intl.formatMessage(messages.later)}</Badge>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepBody({ wizard, step }: { wizard: WizardState; step: StepId }) {
  switch (step) {
    case "basics":
      return <BasicsStep wizard={wizard} />;
    case "keys":
      return <KeysStep wizard={wizard} />;
    case "structure":
      return <StructureStep wizard={wizard} />;
    case "modalities":
      return <ModalitiesStep wizard={wizard} />;
    case "tasks":
      return <TasksStep wizard={wizard} />;
    case "members":
      return <MembersStep wizard={wizard} />;
    case "review":
      return <ReviewStep wizard={wizard} />;
    default:
      return <PlaceholderStep wizard={wizard} step={step} />;
  }
}

function StepLinks({ projectId, step }: { projectId: string; step: StepId }) {
  const index = STEPS.indexOf(step);
  const previous = STEPS[index - 1];
  const next = STEPS[index + 1];
  return (
    <div className="flex justify-between gap-2">
      {previous ? (
        <Link
          to="/projects/$projectId/setup"
          params={{ projectId }}
          search={{ step: previous }}
          className={buttonClasses("ghost")}
        >
          <ArrowLeft aria-hidden />
          <FormattedMessage {...messages.previous} />
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link
          to="/projects/$projectId/setup"
          params={{ projectId }}
          search={{ step: next }}
          className={buttonClasses("secondary")}
          data-guide="wizard-next"
        >
          <FormattedMessage {...messages.next} />
          <ArrowRight aria-hidden />
        </Link>
      )}
    </div>
  );
}

function Wizard({ project, step }: { project: Project; step: StepId }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const published = project.manifestVersion !== null && project.manifestVersion > 0;
  const draft = useQuery({ ...draftQuery(project.id), enabled: !published });
  const publishedText = useQuery({
    ...manifestQuery(project.id, project.manifestVersion ?? 0),
    enabled: published,
  });
  const exact = publishedText.data?.manifest;
  // Members read a published manifest with its encrypted names and guidelines opened.
  const opened = useQuery({
    ...openedManifestQuery(project.id, project.manifestVersion ?? 0, exact ?? ""),
    enabled: exact !== undefined,
  });
  const declared = useQuery(declarationsQuery(project.id));
  const latestVersion = project.manifestVersion ?? 0;
  const text = published
    ? (opened.data?.text ?? exact ?? "")
    : (draft.data?.manifest ?? emptyManifest(latestVersion + 1));
  const encryptText = published
    ? (opened.data?.encrypted ?? hasEncryptedText(exact ?? ""))
    : (draft.data?.encryptText ?? false);
  const problems = useMemo(
    () => (published ? [] : checkManifest(text, { latestVersion, epoch: project.epoch })),
    [published, text, latestVersion, project.epoch],
  );

  const save = (manifest: string, encrypt: boolean) =>
    saveDraft(queryClient, project.id, { manifest, encryptText: encrypt }).catch((error: unknown) =>
      toasts.add({
        title: intl.formatMessage(messages.saveFailed),
        description: errorMessage(intl, error),
        tone: "error",
      }),
    );
  const wizard: WizardState = {
    project,
    text,
    exact: exact ?? text,
    setText: (next) => save(next, encryptText),
    encryptText,
    setEncryptText: (on) => save(text, on),
    problems,
    published,
    declared: !!declared.data,
  };

  const loading = published ? publishedText : draft;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">
            <FormattedMessage {...titleMessage} values={{ title: project.title }} />
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={project.status} />
          </div>
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.intro} />
          </p>
        </div>
        {loading.data !== undefined && <TemplateActions wizard={wizard} />}
      </header>
      <Failure error={loading.error ?? declared.error} />
      <div className="flex flex-col gap-6 md:flex-row">
        <StepNav wizard={wizard} current={step} />
        <main className="flex min-w-0 flex-1 flex-col gap-4" data-guide={`wizard-${step}`}>
          <h2 className="text-xl font-semibold">{intl.formatMessage(stepMessages[step])}</h2>
          {loading.data === undefined ? (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.loading} />
            </p>
          ) : (
            <StepBody wizard={wizard} step={step} />
          )}
          <StepLinks projectId={project.id} step={step} />
        </main>
      </div>
    </div>
  );
}

/** The setup wizard of a project, for its admins. */
export function ProjectSetupPage() {
  const { projectId } = route.useParams();
  const { step = "basics" } = route.useSearch();
  const project = useQuery(projectQuery(projectId));
  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <p role="alert" className="mx-auto max-w-4xl text-sm">
        <FormattedMessage {...messages.notFound} />
      </p>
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
  if (!project.data.membership?.permissions.includes("manifest.edit")) {
    return (
      <p role="alert" className="mx-auto max-w-4xl text-sm">
        <FormattedMessage {...messages.notAdmin} />
      </p>
    );
  }
  return <Wizard project={project.data} step={step} />;
}
