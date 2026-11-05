/**
 * The project setup wizard (spec §11): a project admin turns a project shell into an active
 * project with a signed first manifest. Each step edits one part of the project or of the
 * manifest draft, which the crypto worker keeps encrypted until it is published
 * (`wizard/draft.ts`). The current step is the `step` search parameter.
 *
 * Once a version is published the steps show it read-only, until the admin edits it: the next
 * version's draft starts from the published text (names opened) and is published as version n+1
 * after the orphan checks.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Badge, Button, buttonClasses, cn } from "@yggdrasil/ui";
import { ArrowLeft, ArrowRight, Check, Pencil, Undo2 } from "lucide-react";
import { useMemo, useReducer, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { type Project, projectQuery, sitesQuery } from "../projects/data.ts";
import { EncryptionBadge, StatusBadge } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { toasts } from "../toasts.ts";
import { BasicsStep } from "../wizard/BasicsStep.tsx";
import { deleteDraft, draftQuery, saveDraft } from "../wizard/draft.ts";
import { GuidesStep } from "../wizard/GuidesStep.tsx";
import { KeysStep } from "../wizard/KeysStep.tsx";
import { MembersStep } from "../wizard/MembersStep.tsx";
import { ModalitiesStep } from "../wizard/ModalitiesStep.tsx";
import {
  checkManifest,
  type DraftProblem,
  editManifest,
  emptyManifest,
  stepOf,
} from "../wizard/manifest.ts";
import { ProcessorsStep } from "../wizard/ProcessorsStep.tsx";
import { Failure, stepMessages, type WizardState } from "../wizard/parts.tsx";
import { ReviewStep } from "../wizard/ReviewStep.tsx";
import { StructureStep } from "../wizard/StructureStep.tsx";
import { declarationsQuery, manifestQuery } from "../wizard/setup.ts";
import { STEPS, type StepId } from "../wizard/steps.ts";
import { TasksStep } from "../wizard/TasksStep.tsx";
import { TemplateActions } from "../wizard/TemplateActions.tsx";
import { hasEncryptedText, openedManifestQuery } from "../wizard/text.ts";
import {
  addTouches,
  editTouches,
  leftPointers,
  NOTHING_TOUCHED,
  shownProblems,
  type Touched,
} from "../wizard/touched.ts";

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
  done: { id: "projectSetup.done", defaultMessage: "Done" },
  previous: { id: "projectSetup.previous", defaultMessage: "Previous" },
  next: { id: "projectSetup.next", defaultMessage: "Next" },
  saveFailed: { id: "projectSetup.saveFailed", defaultMessage: "The draft was not saved" },
  edit: { id: "projectSetup.edit", defaultMessage: "Edit the manifest" },
  discard: { id: "projectSetup.discard", defaultMessage: "Discard the draft" },
  discardFailed: {
    id: "projectSetup.discardFailed",
    defaultMessage: "The draft was not discarded",
  },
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

const publishedMessage = defineMessage<{ version: number; next: number }>({
  id: "projectSetup.published",
  defaultMessage:
    "Version {version} of the manifest is in force. Editing it prepares version {next}, which replaces it once published.",
});

const editingMessage = defineMessage<{ version: number; next: number }>({
  id: "projectSetup.editing",
  defaultMessage:
    "You are editing version {next}, saved encrypted in this browser. Version {version} stays in force until you publish. Annotations and answers that use what you remove are mapped or archived when you publish.",
});

const toDoMessage = defineMessage<{ count: number }>({
  id: "projectSetup.toDo",
  defaultMessage: "{count, plural, one {# to do} other {# to do}}",
});

const stepNumberMessage = defineMessage<{ number: number; name: string }>({
  id: "projectSetup.stepNumber",
  defaultMessage: "{number}. {name}",
});

/** Whether a step's own work is finished. */
function isDone(step: StepId, wizard: WizardState): boolean {
  if (step === "keys") return wizard.declared && wizard.project.epoch > 0;
  if (step === "members") return wizard.project.status === "active";
  if (step === "review") return wizard.readOnly;
  return false;
}

function StepNav({ wizard, current }: { wizard: WizardState; current: StepId }) {
  const intl = useIntl();
  // The first version needs a site (spec §11): Basics counts it until there is one.
  const sites = useQuery({ ...sitesQuery(wizard.project.id), enabled: !wizard.published });
  const siteNeeded = !wizard.published && sites.data?.length === 0;
  return (
    <nav aria-label={intl.formatMessage(messages.steps)} className="md:w-60 md:shrink-0">
      <ol className="flex flex-col gap-0.5" data-guide="wizard-steps">
        {STEPS.map((step, index) => {
          const problems = wizard.readOnly
            ? 0
            : wizard.problems.filter((p) => stepOf(p.pointer) === step).length +
              (step === "basics" && siteNeeded ? 1 : 0);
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
                  <Badge data-guide={`wizard-step-${step}-todo`}>
                    {intl.formatMessage(toDoMessage, { count: problems })}
                  </Badge>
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
    case "processors":
      return <ProcessorsStep wizard={wizard} />;
    case "members":
      return <MembersStep wizard={wizard} />;
    case "guides":
      return <GuidesStep wizard={wizard} />;
    case "review":
      return <ReviewStep wizard={wizard} />;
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

/** The next version's draft over a published manifest: start it, or discard it. */
function EditBar({ wizard }: { wizard: WizardState }) {
  const version = wizard.project.manifestVersion ?? 0;
  if (!wizard.published) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-subtle p-3"
      data-guide="manifest-edit"
    >
      <p className="min-w-0 flex-1 text-sm">
        <FormattedMessage
          {...(wizard.editing ? editingMessage : publishedMessage)}
          values={{ version, next: version + 1 }}
        />
      </p>
      {wizard.editing ? (
        <Button variant="ghost" onPress={wizard.discardEdits} data-guide="manifest-discard">
          <Undo2 aria-hidden />
          <FormattedMessage {...messages.discard} />
        </Button>
      ) : (
        <Button
          variant="primary"
          isDisabled={wizard.base === undefined}
          onPress={wizard.startEditing}
          data-guide="manifest-start-edit"
        >
          <Pencil aria-hidden />
          <FormattedMessage {...messages.edit} />
        </Button>
      )}
    </div>
  );
}

function Wizard({ project, step }: { project: Project; step: StepId }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const published = project.manifestVersion !== null && project.manifestVersion > 0;
  const latestVersion = project.manifestVersion ?? 0;
  const draft = useQuery(draftQuery(project.id));
  const publishedText = useQuery({
    ...manifestQuery(project.id, latestVersion),
    enabled: published,
  });
  const exact = publishedText.data?.manifest;
  // Members read a published manifest with its encrypted names and guidelines opened.
  const opened = useQuery({
    ...openedManifestQuery(project.id, latestVersion, exact ?? ""),
    enabled: exact !== undefined,
  });
  const declared = useQuery(declarationsQuery(project.id));
  const [refusal, setRefusal] = useState<{
    text: string;
    problems: readonly DraftProblem[];
  } | null>(null);
  const stored = draft.data ?? null;
  const editing = published && stored !== null;
  const readOnly = published && !editing;
  const base = published && opened.data ? opened.data.text : undefined;
  const text = stored
    ? stored.manifest
    : published
      ? (opened.data?.text ?? exact ?? "")
      : emptyManifest(latestVersion + 1);
  const encryptText = stored
    ? stored.encryptText
    : published
      ? (opened.data?.encrypted ?? hasEncryptedText(exact ?? ""))
      : false;
  const checked = useMemo(
    () => (readOnly ? [] : checkManifest(text, { latestVersion, epoch: project.epoch }, exact)),
    [readOnly, text, latestVersion, project.epoch, exact],
  );
  const problems = useMemo(
    () => (refusal && refusal.text === text ? [...checked, ...refusal.problems] : checked),
    [checked, refusal, text],
  );
  // Problems show at a field once it was edited or left, and everywhere once Review was reached.
  const [touched, setTouched] = useState<Touched>(NOTHING_TOUCHED);
  const [reviewed, setReviewed] = useState(false);
  if (step === "review" && !reviewed) setReviewed(true);
  const shown = useMemo(
    () => shownProblems(problems, touched, reviewed || step === "review"),
    [problems, touched, reviewed, step],
  );

  // The draft query tells its observers of a change a tick later, but a controlled field must
  // re-render with its new text within the keystroke's event, or React puts the old text back and
  // the caret jumps to the end. Rendering again now reads the query's new data at once.
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const save = (manifest: string, encrypt: boolean) => {
    const write = saveDraft(queryClient, project.id, { manifest, encryptText: encrypt });
    rerender();
    return write.catch((error: unknown) =>
      toasts.add({
        title: intl.formatMessage(messages.saveFailed),
        description: errorMessage(intl, error),
        tone: "error",
      }),
    );
  };
  const wizard: WizardState = {
    project,
    text,
    exact: readOnly ? (exact ?? text) : text,
    base,
    setText: (next) => {
      setTouched((current) => addTouches(current, editTouches(text, next)));
      return save(next, encryptText);
    },
    encryptText,
    setEncryptText: (on) => save(text, on),
    problems,
    shown,
    touch: (pointers) => setTouched((current) => addTouches(current, pointers)),
    refuse: (refused) => setRefusal({ text, problems: refused }),
    published,
    editing,
    readOnly,
    startEditing: () => {
      if (base === undefined) return;
      save(
        editManifest(base, (manifest) => {
          manifest.manifestVersion = latestVersion + 1;
        }),
        opened.data?.encrypted ?? false,
      );
    },
    discardEdits: () => {
      deleteDraft(queryClient, project.id).catch((error: unknown) =>
        toasts.add({
          title: intl.formatMessage(messages.discardFailed),
          description: errorMessage(intl, error),
          tone: "error",
        }),
      );
    },
    declared: !!declared.data,
  };

  const loaded =
    draft.data !== undefined && (!published || (exact !== undefined && !opened.isPending));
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
        <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1.5">
          <h1 className="text-2xl font-semibold">
            <FormattedMessage {...titleMessage} values={{ title: project.title }} />
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={project.status} />
            {/* Open or not is chosen with the key: nothing to show before it exists. */}
            {project.epoch > 0 && <EncryptionBadge project={project} />}
          </div>
          {!published && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.intro} />
            </p>
          )}
        </div>
        {loaded && <TemplateActions wizard={wizard} />}
      </header>
      <Failure error={draft.error ?? publishedText.error ?? opened.error ?? declared.error} />
      {loaded && <EditBar wizard={wizard} />}
      <div className="flex flex-col gap-6 md:flex-row">
        <StepNav wizard={wizard} current={step} />
        <main
          className="flex min-w-0 flex-1 flex-col gap-4"
          data-guide={`wizard-${step}`}
          onBlur={(event) => {
            const left = leftPointers(event.target, event.relatedTarget);
            if (left.size > 0) wizard.touch(left);
          }}
        >
          <h2 className="text-xl font-semibold">{intl.formatMessage(stepMessages[step])}</h2>
          {loaded ? (
            <StepBody wizard={wizard} step={step} />
          ) : (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.loading} />
            </p>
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
  usePageGuide(TOURS[`setup.${step}`], "setup");
  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p role="alert" className="mx-auto max-w-4xl text-sm">
          <FormattedMessage {...messages.notFound} />
        </p>
        <ProjectForgotten projectId={projectId} />
      </div>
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
