/**
 * Step 8, guides (spec §11 step 8, §12): the members' introduction, a guideline per option, level
 * or label (shown as cards with the task), the walkthroughs generated from the draft as readers
 * and uploaders will see them, and a live preview of the upload form and the task panel. Task
 * guidelines are written in the tasks step.
 */
import type { Manifest, Task, Text } from "@yggdrasil/specs";
import { Badge, Tab, TabList, TabPanel, Tabs, TextArea, TextField } from "@yggdrasil/ui";
import { useMemo, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { MODE_KEYS, TOOL_KEYS } from "../annotate/keys.ts";
import type { FieldContext } from "../fields/check.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { GuidelineCards, guidelineItems } from "../guides/GuidelineCards.tsx";
import { uploadTour, workspaceTour } from "../guides/generate.ts";
import { resolveTour } from "../guides/resolve.ts";
import { registry } from "../plugins.ts";
import { typeName, useText } from "./items.tsx";
import { type Draft, type DraftTask, readDraft, useDraft } from "./model.ts";
import { ReadOnly, Section, type WizardState } from "./parts.tsx";

const messages = defineMessages({
  introTitle: { id: "wizard.guides.introTitle", defaultMessage: "Introduction" },
  intro: { id: "wizard.guides.intro", defaultMessage: "Introduction for members" },
  introText: {
    id: "wizard.guides.introText",
    defaultMessage:
      "Shown at the start of the workspace guide: what the project is and what readers should look for.",
  },
  encrypted: {
    id: "wizard.guides.encrypted",
    defaultMessage: "This text is encrypted and cannot be edited here.",
  },
  guidelinesTitle: {
    id: "wizard.guides.guidelinesTitle",
    defaultMessage: "Option and label guidelines",
  },
  guidelinesText: {
    id: "wizard.guides.guidelinesText",
    defaultMessage:
      "A guideline per option, level or label, shown as a card with the task. Task guidelines are written in the tasks step.",
  },
  noGuidelines: {
    id: "wizard.guides.noGuidelines",
    defaultMessage: "No task has options, levels or labels yet.",
  },
  walkthroughsTitle: { id: "wizard.guides.walkthroughsTitle", defaultMessage: "Walkthroughs" },
  walkthroughsText: {
    id: "wizard.guides.walkthroughsText",
    defaultMessage:
      "Generated from the manifest. Each page's Guide button shows its walkthrough, one element at a time; steps for elements not on screen are skipped.",
  },
  workspace: { id: "wizard.guides.workspace", defaultMessage: "Workspace" },
  upload: { id: "wizard.guides.upload", defaultMessage: "Upload" },
  previewTitle: { id: "wizard.guides.previewTitle", defaultMessage: "Preview" },
  previewText: {
    id: "wizard.guides.previewText",
    defaultMessage:
      "The upload form and the task panel this draft generates. Answers here are not saved.",
  },
  previewTabs: { id: "wizard.guides.previewTabs", defaultMessage: "Preview" },
  uploadForm: { id: "wizard.guides.uploadForm", defaultMessage: "Upload form" },
  taskPanel: { id: "wizard.guides.taskPanel", defaultMessage: "Task panel" },
  pseudonym: { id: "wizard.guides.pseudonym", defaultMessage: "Pseudonym" },
  noImaging: {
    id: "wizard.guides.noImaging",
    defaultMessage: "No imaging modality: uploaders add patients and fill in their forms.",
  },
  noForm: { id: "wizard.guides.noForm", defaultMessage: "No clinical form." },
  noTasks: { id: "wizard.guides.noTasks", defaultMessage: "No task yet." },
  patient: { id: "wizard.guides.patient", defaultMessage: "Patient" },
  study: { id: "wizard.guides.study", defaultMessage: "Study" },
  required: { id: "wizard.guides.required", defaultMessage: "Required" },
});

const entryMessage = defineMessage<{ entry: string; formats: string }>({
  id: "wizard.guides.entry",
  defaultMessage: "{entry}: {formats}",
});
const sequencesMessage = defineMessage<{ sequences: string }>({
  id: "wizard.guides.sequences",
  defaultMessage: "Sequences: {sequences}",
});
const timepointsMessage = defineMessage<{ timepoints: string }>({
  id: "wizard.guides.timepoints",
  defaultMessage: "Timepoints: {timepoints}",
});
const requiredSeriesMessage = defineMessage<{ series: string }>({
  id: "wizard.guides.requiredSeries",
  defaultMessage: "Each study needs: {series}",
});
const seriesSection = defineMessage<{ entry: string }>({
  id: "wizard.guides.seriesSection",
  defaultMessage: "Series of {entry}",
});
const assetSection = defineMessage<{ entry: string }>({
  id: "wizard.guides.assetSection",
  defaultMessage: "Image of {entry}",
});
const regionSection = defineMessage<{ task: string }>({
  id: "wizard.guides.regionSection",
  defaultMessage: "Region drawn by {task}",
});
const guidelineLabel = defineMessage<{ name: string }>({
  id: "wizard.guides.guidelineLabel",
  defaultMessage: "Guideline for {name}",
});
const toolMessage = defineMessage<{ key: string }>({
  id: "wizard.guides.tool",
  defaultMessage: "Drawn on the image. {key} arms the tool.",
});

const encrypted = (text: Text | undefined) => text !== undefined && typeof text !== "string";

function Intro({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const intro = draft.guides?.intro;
  return (
    <Section title={intl.formatMessage(messages.introTitle)} guide="guides-intro">
      <TextArea
        label={intl.formatMessage(messages.intro)}
        description={intl.formatMessage(encrypted(intro) ? messages.encrypted : messages.introText)}
        value={intro === undefined ? "" : text(intro)}
        isDisabled={encrypted(intro)}
        maxLength={20000}
        onChange={(value) =>
          edit((d) => {
            d.guides ??= {};
            if (value) d.guides.intro = value;
            else delete d.guides.intro;
          })
        }
      />
    </Section>
  );
}

function TaskGuidelines({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const tasks = draft.tasks.flatMap((task) => {
    const guidelines = registry.annotationType(task.type)?.guidelines;
    if (!guidelines) return [];
    let items: ReturnType<typeof guidelines.items> = [];
    try {
      items = guidelines.items(task.config);
    } catch {
      return [];
    }
    return items.length > 0 ? [{ task, guidelines, items }] : [];
  });
  return (
    <Section title={intl.formatMessage(messages.guidelinesTitle)} guide="guides-guidelines">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.guidelinesText} />
      </p>
      {tasks.length === 0 && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noGuidelines} />
        </p>
      )}
      {tasks.map(({ task, guidelines, items }) => (
        <fieldset
          key={task.id}
          className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
          data-guide={`guides-task-${task.id}`}
        >
          <legend className="mb-1 text-sm font-semibold">
            {text(task.name) || task.id}{" "}
            <span className="font-normal text-fg-muted">{typeName(task.type)}</span>
          </legend>
          {items.map((item) => {
            const name = text(item.name) || item.id;
            return (
              <div key={item.id} className="flex items-start gap-2">
                {item.color && (
                  <span
                    aria-hidden
                    className="mt-6 size-3 shrink-0 rounded-full border border-line-strong"
                    style={{ backgroundColor: item.color }}
                  />
                )}
                <TextArea
                  className="flex-1"
                  label={intl.formatMessage(guidelineLabel, { name })}
                  description={
                    encrypted(item.guideline) ? intl.formatMessage(messages.encrypted) : undefined
                  }
                  value={item.guideline === undefined ? "" : text(item.guideline)}
                  isDisabled={encrypted(item.guideline)}
                  maxLength={20000}
                  onChange={(value) =>
                    edit((d) => {
                      const target = d.tasks.find((candidate) => candidate.id === task.id);
                      if (!target) return;
                      target.config = guidelines.withGuideline(
                        target.config,
                        item.id,
                        value || undefined,
                      ) as Record<string, unknown>;
                    })
                  }
                />
              </div>
            );
          })}
        </fieldset>
      ))}
    </Section>
  );
}

function useTourText() {
  const intl = useIntl();
  const text = useText();
  return useMemo(
    () => ({
      registry,
      text,
      list: (items: readonly string[]) => intl.formatList(items, { type: "conjunction" }),
    }),
    [intl, text],
  );
}

function Walkthroughs({ manifest }: { manifest: Manifest }) {
  const intl = useIntl();
  const options = useTourText();
  const tours = [
    { label: messages.workspace, tour: workspaceTour({ ...options, manifest }) },
    { label: messages.upload, tour: uploadTour({ ...options, manifest }) },
  ];
  return (
    <Section title={intl.formatMessage(messages.walkthroughsTitle)} guide="guides-walkthroughs">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.walkthroughsText} />
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        {tours.map(({ label, tour }) => (
          <div key={tour.id} className="flex flex-col gap-2" data-guide={`guides-tour-${tour.id}`}>
            <h4 className="text-sm font-semibold">{intl.formatMessage(label)}</h4>
            <ol className="flex list-decimal flex-col gap-2 ps-5 text-sm">
              {resolveTour(intl, tour).map((step, index) => (
                <li key={index} data-guide="guides-step" data-anchor={step.anchor}>
                  {step.title && <p className="font-medium">{step.title}</p>}
                  {step.body.map((paragraph, i) => (
                    <p key={i} className={i > 0 ? "text-fg-muted" : undefined}>
                      {paragraph}
                    </p>
                  ))}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </Section>
  );
}

function UploadPreview({ draft }: { draft: Draft }) {
  const intl = useIntl();
  const text = useText();
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const list = (items: readonly string[]) => intl.formatList(items, { type: "conjunction" });
  const imaging = draft.modalities.filter(
    (entry) => (registry.modality(entry.plugin)?.descriptor.formats.length ?? 0) > 0,
  );
  const structure = draft.structure;
  const form = structure?.clinicalForm ?? [];
  const entryName = (id: string) => {
    const entry = draft.modalities.find((candidate) => candidate.id === id);
    return entry?.name === undefined ? id : text(entry.name) || id;
  };
  const required = (structure?.requiredSeries ?? []).map((rule) => {
    const entry = draft.modalities.find((candidate) => candidate.id === rule.modality);
    const sequence = entry?.sequences?.find((candidate) => candidate.id === rule.sequence);
    return sequence
      ? `${entryName(rule.modality)} ${text(sequence.name) || sequence.id}`
      : entryName(rule.modality);
  });
  return (
    <div className="flex flex-col gap-3" data-guide="guides-preview-upload">
      {imaging.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noImaging} />
        </p>
      ) : (
        <ul className="flex flex-col gap-1 rounded-panel border border-dashed border-line-strong p-3 text-sm">
          {imaging.map((entry) => {
            const formats =
              registry
                .modality(entry.plugin)
                ?.descriptor.formats.filter((f) => !entry.formats || entry.formats.includes(f.id))
                .map((f) => f.name) ?? [];
            return (
              <li key={entry.id}>
                <p>
                  {intl.formatMessage(entryMessage, {
                    entry: entryName(entry.id),
                    formats: list(formats),
                  })}
                </p>
                {entry.sequences && entry.sequences.length > 0 && (
                  <p className="text-fg-muted">
                    {intl.formatMessage(sequencesMessage, {
                      sequences: list(entry.sequences.map((s) => text(s.name) || s.id)),
                    })}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <TextField label={intl.formatMessage(messages.pseudonym)} isDisabled className="max-w-xs" />
      {form.length > 0 ? (
        <FieldRenderer
          fields={form}
          values={answers}
          onChange={(id, value) => setAnswers((current) => ({ ...current, [id]: value }))}
          registry={registry}
        />
      ) : (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noForm} />
        </p>
      )}
      {(structure?.timepoints?.length ?? 0) > 0 && (
        <p className="text-sm">
          {intl.formatMessage(timepointsMessage, {
            timepoints: list((structure?.timepoints ?? []).map((t) => text(t.name) || t.id)),
          })}
        </p>
      )}
      {required.length > 0 && (
        <p className="text-sm">
          {intl.formatMessage(requiredSeriesMessage, { series: list(required) })}
        </p>
      )}
    </div>
  );
}

/** The task panel's sections for a draft: one per level, series and image ones per modality. */
function previewSections(
  draft: Draft,
  intl: ReturnType<typeof useIntl>,
  text: ReturnType<typeof useText>,
) {
  const name = (value: DraftTask["name"] | undefined, fallback: string) =>
    (value === undefined ? "" : text(value)) || fallback;
  const sections: { key: string; heading: string; tasks: DraftTask[] }[] = [];
  const add = (key: string, heading: string, tasks: DraftTask[]) => {
    if (tasks.length > 0) sections.push({ key, heading, tasks });
  };
  add(
    "patient",
    intl.formatMessage(messages.patient),
    draft.tasks.filter((t) => t.level === "patient"),
  );
  add(
    "study",
    intl.formatMessage(messages.study),
    draft.tasks.filter((t) => t.level === "study"),
  );
  for (const entry of draft.modalities) {
    const entryName = name(entry.name, entry.id);
    add(
      `series-${entry.id}`,
      intl.formatMessage(seriesSection, { entry: entryName }),
      draft.tasks.filter((t) => t.level === "series" && t.modality === entry.id),
    );
    add(
      `asset-${entry.id}`,
      intl.formatMessage(assetSection, { entry: entryName }),
      draft.tasks.filter((t) => t.level === "asset" && t.modality === entry.id),
    );
  }
  for (const task of draft.tasks) {
    add(
      `region-${task.id}`,
      intl.formatMessage(regionSection, { task: name(task.name, task.id) }),
      draft.tasks.filter((t) => t.level === "region" && t.regionOf === task.id),
    );
  }
  return sections;
}

function DrawnTask({ task }: { task: DraftTask }) {
  const intl = useIntl();
  const text = useText();
  const type = registry.annotationType(task.type);
  let labels: readonly { id: string; name: DraftTask["name"]; color: string }[] = [];
  try {
    labels = type?.shape?.labels(task.config) ?? type?.labelmap?.labels(task.config) ?? [];
  } catch {
    labels = [];
  }
  const key = type?.shape ? TOOL_KEYS[type.shape.geometry] : MODE_KEYS.brush;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex items-center gap-2 text-sm font-medium">
        {text(task.name) || task.id}
        {task.required && <Badge>{intl.formatMessage(messages.required)}</Badge>}
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {labels.map((label) => (
          <li
            key={label.id}
            className="flex items-center gap-1.5 rounded-control border border-line px-2 py-1 text-sm"
          >
            <span
              aria-hidden
              className="size-3 rounded-full border border-line-strong"
              style={{ backgroundColor: label.color }}
            />
            {text(label.name) || label.id}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-muted">
        {intl.formatMessage(toolMessage, { key: key.toUpperCase() })}
      </p>
    </div>
  );
}

const PREVIEW_PATH = {
  patient: "preview",
  study: "preview",
  series: "preview",
  asset: "preview",
  annotation: "preview",
};

function TaskPanelPreview({ draft }: { draft: Draft }) {
  const intl = useIntl();
  const text = useText();
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const sections = previewSections(draft, intl, text);
  const guidelines = draft.guides?.tasks;
  // Show-if reads the preview's answers, whatever level they were given at.
  const context: FieldContext = {
    items: draft.tasks,
    path: PREVIEW_PATH,
    answer: (id) => {
      const task = draft.tasks.find((candidate) => candidate.id === id);
      const value = answers[id];
      if (!task || value === undefined) return undefined;
      return registry.annotationType(task.type)?.conditionValue?.(value);
    },
  };
  if (sections.length === 0) {
    return (
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.noTasks} />
      </p>
    );
  }
  return (
    <div className="flex max-w-md flex-col gap-4" data-guide="guides-preview-tasks">
      {sections.map((section) => (
        <section key={section.key} className="flex flex-col gap-3" aria-label={section.heading}>
          <h4 className="text-xs font-medium text-fg-muted uppercase">{section.heading}</h4>
          {section.tasks.map((task) => {
            const type = registry.annotationType(task.type);
            return (
              <div
                key={task.id}
                className="flex flex-col gap-1.5"
                data-guide={`preview-task-${task.id}`}
              >
                {type?.shape || type?.labelmap ? (
                  <DrawnTask task={task} />
                ) : (
                  <FieldRenderer
                    fields={[task]}
                    values={answers}
                    onChange={(id, value) => setAnswers((current) => ({ ...current, [id]: value }))}
                    registry={registry}
                    context={context}
                    density="compact"
                  />
                )}
                <GuidelineCards
                  task={task as unknown as Task}
                  registry={registry}
                  guideline={guidelines?.[task.id]}
                  text={text}
                  defaultOpen={guidelineItems(task as unknown as Task, registry).length > 0}
                />
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function Preview({ draft }: { draft: Draft }) {
  const intl = useIntl();
  return (
    <Section title={intl.formatMessage(messages.previewTitle)} guide="guides-preview">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.previewText} />
      </p>
      <Tabs>
        <TabList aria-label={intl.formatMessage(messages.previewTabs)}>
          <Tab id="upload" data-guide="guides-preview-tab-upload">
            {intl.formatMessage(messages.uploadForm)}
          </Tab>
          <Tab id="tasks" data-guide="guides-preview-tab-tasks">
            {intl.formatMessage(messages.taskPanel)}
          </Tab>
        </TabList>
        <TabPanel id="upload">
          <UploadPreview draft={draft} />
        </TabPanel>
        <TabPanel id="tasks">
          <TaskPanelPreview draft={draft} />
        </TabPanel>
      </Tabs>
    </Section>
  );
}

export function GuidesStep({ wizard }: { wizard: WizardState }) {
  const draft = readDraft(wizard.text);
  return (
    <div className="flex flex-col gap-4">
      <ReadOnly wizard={wizard}>
        <Intro wizard={wizard} />
        <TaskGuidelines wizard={wizard} />
      </ReadOnly>
      <Walkthroughs manifest={draft as unknown as Manifest} />
      <Preview draft={draft} />
    </div>
  );
}
