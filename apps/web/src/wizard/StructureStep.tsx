/**
 * Step 3, data structure (spec §11 step 3): study timepoints, the series every study needs, and
 * the patient-level clinical form, built from the annotation-type vocabulary and previewed with
 * `FieldRenderer`.
 */
import { OptionsEditor } from "@yggdrasil/annotation-classification";
import { pluginRef } from "@yggdrasil/plugin-api";
import { Button, Checkbox, CheckboxGroup, IconButton, Select, SelectItem } from "@yggdrasil/ui";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { holdsFiles } from "../annotate/regions.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { registry } from "../plugins.ts";
import { typeName } from "../pluginText.ts";
import { ItemList, useSelectedItem } from "./ItemList.tsx";
import {
  ConfigField,
  conditionRefs,
  IdField,
  ItemCard,
  initialConfig,
  moveItem,
  NameField,
  RequiredField,
  ShowIfField,
  useText,
} from "./items.tsx";
import { parseManifest, problemsAt } from "./manifest.ts";
import {
  type DraftField,
  dropRefs,
  freshId,
  idFollowingName,
  type Named,
  readDraft,
  renamed,
  renameRefs,
  structureOf,
  useDraft,
} from "./model.ts";
import { fieldError, ProblemList } from "./ProblemList.tsx";
import { GoToStep, ReadOnly, Section, type WizardState } from "./parts.tsx";
import { WorkspacePreview } from "./preview/WorkspacePreview.tsx";

const messages = defineMessages({
  timepointsTitle: { id: "wizard.structure.timepointsTitle", defaultMessage: "Timepoints" },
  timepointsText: {
    id: "wizard.structure.timepointsText",
    defaultMessage:
      "Study timepoints, such as baseline and follow-up. Leave empty when studies have none.",
  },
  addTimepoint: { id: "wizard.structure.addTimepoint", defaultMessage: "Add timepoint" },
  seriesTitle: { id: "wizard.structure.seriesTitle", defaultMessage: "Required series" },
  seriesText: {
    id: "wizard.structure.seriesText",
    defaultMessage: "Series every study must contain, for example one per MRI sequence.",
  },
  noModalities: {
    id: "wizard.structure.noModalities",
    defaultMessage: "Add a modality first (step Modalities).",
  },
  modality: { id: "wizard.structure.modality", defaultMessage: "Modality" },
  sequence: { id: "wizard.structure.sequence", defaultMessage: "Sequence" },
  anySequence: { id: "wizard.structure.anySequence", defaultMessage: "Any sequence" },
  timepoints: { id: "wizard.structure.timepoints", defaultMessage: "At timepoints" },
  everyTimepoint: {
    id: "wizard.structure.everyTimepoint",
    defaultMessage: "None ticked: at every timepoint.",
  },
  addSeries: { id: "wizard.structure.addSeries", defaultMessage: "Add required series" },
  formTitle: { id: "wizard.structure.formTitle", defaultMessage: "Clinical form" },
  formText: {
    id: "wizard.structure.formText",
    defaultMessage: "Patient-level fields filled in at upload, typed like annotation tasks.",
  },
  noFields: { id: "wizard.structure.noFields", defaultMessage: "No fields." },
  fieldType: { id: "wizard.structure.fieldType", defaultMessage: "Field type" },
  addField: { id: "wizard.structure.addField", defaultMessage: "Add field" },
  previewTitle: { id: "wizard.structure.previewTitle", defaultMessage: "Form preview" },
  previewText: {
    id: "wizard.structure.previewText",
    defaultMessage: "The form as uploaders see it. Answers here are not kept.",
  },
});

const seriesMessage = defineMessage<{ position: number }>({
  id: "wizard.structure.seriesRow",
  defaultMessage: "Required series {position, number}",
});

const removeSeriesMessage = defineMessage<{ position: number }>({
  id: "wizard.structure.removeSeries",
  defaultMessage: "Remove required series {position, number}",
});

const ANY = "*any";

/** Members of a clinical form field whose problems show at their own input. */
const INLINE = ["name", "id"] as const;

function Timepoints({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const timepoints = draft.structure?.timepoints ?? [];
  const change = (next: Named[]) =>
    edit((d) => {
      const ids = timepoints.map((t) => t.id);
      const removed = ids.filter((id) => !next.some((t) => t.id === id));
      const rename = renamed(timepoints, next);
      if (rename) renameRefs(d, "timepoint", ids, ...rename);
      else for (const id of removed) dropRefs(d, "timepoint", id);
      structureOf(d).timepoints = next;
    });
  return (
    <Section
      title={intl.formatMessage(messages.timepointsTitle)}
      guide="wizard-timepoints"
      pointer="/structure/timepoints"
      help={<FormattedMessage {...messages.timepointsText} />}
    >
      <OptionsEditor
        label={intl.formatMessage(messages.timepointsTitle)}
        options={timepoints}
        onChange={change}
        min={0}
        text={text}
        idPrefix="timepoint"
        addLabel={intl.formatMessage(messages.addTimepoint)}
      />
      <ProblemList problems={problemsAt(wizard.shown, "/structure/timepoints")} />
    </Section>
  );
}

function RequiredSeries({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const required = draft.structure?.requiredSeries ?? [];
  const timepoints = draft.structure?.timepoints ?? [];
  const update = (index: number, change: (row: (typeof required)[number]) => void) =>
    edit((d) => {
      const row = d.structure?.requiredSeries?.[index];
      if (row) change(row);
    });
  return (
    <Section
      title={intl.formatMessage(messages.seriesTitle)}
      guide="wizard-required-series"
      pointer="/structure/requiredSeries"
      deep={false}
      help={<FormattedMessage {...messages.seriesText} />}
    >
      {required.length > 0 && (
        <ol className="flex flex-col gap-2">
          {required.map((row, index) => {
            const entry = draft.modalities.find((m) => m.id === row.modality);
            const position = index + 1;
            return (
              <li
                // Rows have no identity of their own.
                key={index}
                className="flex flex-wrap items-start gap-3 rounded-panel border border-line p-3"
                data-guide="required-series"
                data-pointer={`/structure/requiredSeries/${index}`}
                aria-label={intl.formatMessage(seriesMessage, { position })}
              >
                <Select
                  label={intl.formatMessage(messages.modality)}
                  value={entry ? row.modality : null}
                  onChange={(key) =>
                    key !== null &&
                    update(index, (r) => {
                      r.modality = String(key);
                      delete r.sequence;
                    })
                  }
                  isRequired
                  className="min-w-40"
                >
                  {draft.modalities.map((m) => (
                    <SelectItem key={m.id} id={m.id}>
                      {m.name === undefined ? m.id : text(m.name)}
                    </SelectItem>
                  ))}
                </Select>
                {entry?.sequences && (
                  <Select
                    label={intl.formatMessage(messages.sequence)}
                    value={row.sequence ?? ANY}
                    onChange={(key) =>
                      key !== null &&
                      update(index, (r) => {
                        if (key === ANY) delete r.sequence;
                        else r.sequence = String(key);
                      })
                    }
                    className="min-w-40"
                  >
                    <SelectItem id={ANY}>{intl.formatMessage(messages.anySequence)}</SelectItem>
                    {entry.sequences.map((s) => (
                      <SelectItem key={s.id} id={s.id}>
                        {text(s.name) || s.id}
                      </SelectItem>
                    ))}
                  </Select>
                )}
                {timepoints.length > 0 && (
                  <CheckboxGroup
                    label={intl.formatMessage(messages.timepoints)}
                    description={intl.formatMessage(messages.everyTimepoint)}
                    value={row.timepoints ?? []}
                    onChange={(ids) =>
                      update(index, (r) => {
                        const ordered = timepoints
                          .map((t) => t.id)
                          .filter((id) => ids.includes(id));
                        if (ordered.length > 0) r.timepoints = ordered;
                        else delete r.timepoints;
                      })
                    }
                  >
                    {timepoints.map((t) => (
                      <Checkbox key={t.id} value={t.id}>
                        {text(t.name) || t.id}
                      </Checkbox>
                    ))}
                  </CheckboxGroup>
                )}
                <IconButton
                  icon={Trash2}
                  label={intl.formatMessage(removeSeriesMessage, { position })}
                  className="ms-auto"
                  onPress={() =>
                    edit((d) => {
                      d.structure?.requiredSeries?.splice(index, 1);
                    })
                  }
                />
                <div className="basis-full">
                  <ProblemList
                    problems={problemsAt(wizard.shown, `/structure/requiredSeries/${index}`)}
                  />
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {draft.modalities.length === 0 ? (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.noModalities} />
          <GoToStep step="modalities" />
        </p>
      ) : (
        <Button
          className="self-start"
          onPress={() =>
            edit((d) => {
              const first = d.modalities[0];
              if (!first) return;
              const structure = structureOf(d);
              structure.requiredSeries = [
                ...(structure.requiredSeries ?? []),
                { modality: first.id },
              ];
            })
          }
        >
          <Plus aria-hidden />
          <FormattedMessage {...messages.addSeries} />
        </Button>
      )}
      <ProblemList
        problems={problemsAt(wizard.shown, "/structure/requiredSeries").filter(
          (p) => !/^\/structure\/requiredSeries\/[0-9]/.test(p.pointer),
        )}
      />
    </Section>
  );
}

/**
 * Types a clinical form field may have: those answerable at the patient level with a control,
 * whose answer lives in the patient's metadata alone (no files).
 */
const FIELD_TYPES = registry
  .annotationTypes()
  .filter((type) => type.levels.includes("patient") && type.input && !holdsFiles(type))
  .map((type) => ({ ref: pluginRef(type), type }));

function FieldTypeSelect({
  value,
  onChange,
  label,
}: {
  value: string | null;
  onChange: (type: string) => void;
  label: string;
}) {
  const intl = useIntl();
  return (
    <Select
      label={label}
      value={value}
      onChange={(key) => key !== null && onChange(String(key))}
      className="min-w-40"
    >
      {FIELD_TYPES.map(({ ref, type }) => (
        <SelectItem key={ref} id={ref}>
          {typeName(intl, type)}
        </SelectItem>
      ))}
    </Select>
  );
}

function FormFields({ wizard }: { wizard: WizardState }) {
  const intl = useIntl();
  const text = useText();
  const { draft, edit } = useDraft(wizard);
  const form = draft.structure?.clinicalForm ?? [];
  const [type, setType] = useState<string>(FIELD_TYPES[0]?.ref ?? "");
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const update = (index: number, change: (field: DraftField) => void) =>
    edit((d) => {
      const field = d.structure?.clinicalForm?.[index];
      if (field) change(field);
    });
  const selection = useSelectedItem("form", form.length);
  const add = () => {
    selection[1](form.length);
    edit((d) => {
      const structure = structureOf(d);
      const fields = structure.clinicalForm ?? [];
      const id = freshId(
        `field-${fields.length + 1}`,
        fields.map((f) => f.id),
      );
      const config = initialConfig(type);
      structure.clinicalForm = [...fields, { id, name: "", type, ...(config && { config }) }];
    });
  };

  return (
    <>
      <Section
        title={intl.formatMessage(messages.formTitle)}
        guide="wizard-clinical-form"
        pointer="/structure/clinicalForm"
        deep={false}
        help={<FormattedMessage {...messages.formText} />}
      >
        {form.length === 0 ? (
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.noFields} />
          </p>
        ) : (
          <ItemList
            selection={selection}
            label={intl.formatMessage(messages.formTitle)}
            guide={(index) => `form-field-row-${index}`}
            rows={form.map((field, index) => {
              const type = registry.annotationType(field.type);
              return {
                title: text(field.name) || field.id,
                summary: type ? typeName(intl, type) : field.type,
                problems: problemsAt(wizard.shown, `/structure/clinicalForm/${index}`).length,
              };
            })}
            detail={(index) => {
              const field = form[index];
              if (!field) return null;
              const title = text(field.name) || field.id;
              return (
                <ItemCard
                  // Keyed by position: keying by the ID would remount a card while its ID is typed.
                  key={index}
                  title={title}
                  guide={`form-field-${index}`}
                  index={index}
                  count={form.length}
                  onMove={(to) =>
                    edit((d) => {
                      if (d.structure?.clinicalForm) moveItem(d.structure.clinicalForm, index, to);
                    })
                  }
                  onRemove={() =>
                    edit((d) => {
                      d.structure?.clinicalForm?.splice(index, 1);
                    })
                  }
                  pointer={`/structure/clinicalForm/${index}`}
                  problems={problemsAt(wizard.shown, `/structure/clinicalForm/${index}`).filter(
                    (p) =>
                      !INLINE.some((m) => p.pointer === `/structure/clinicalForm/${index}/${m}`),
                  )}
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <NameField
                      value={field.name}
                      error={fieldError(
                        intl,
                        wizard.shown,
                        `/structure/clinicalForm/${index}/name`,
                      )}
                      onChange={(name) =>
                        edit((d) => {
                          const fields = d.structure?.clinicalForm ?? [];
                          const target = fields[index];
                          if (!target) return;
                          // A new field's ID follows its name until the admin types one.
                          const next = publishedFields(wizard.base).has(target.id)
                            ? undefined
                            : idFollowingName(
                                target.id,
                                typeof target.name === "string" ? target.name : "",
                                name,
                                "field",
                                fields.map((f) => f.id),
                              );
                          if (next) {
                            renameRefs(
                              d,
                              "field",
                              fields.map((f) => f.id),
                              target.id,
                              next,
                            );
                            target.id = next;
                          }
                          target.name = name;
                        })
                      }
                    />
                    <IdField
                      value={field.id}
                      error={fieldError(intl, wizard.shown, `/structure/clinicalForm/${index}/id`)}
                      onChange={(id) =>
                        edit((d) => {
                          const fields = d.structure?.clinicalForm ?? [];
                          const target = fields[index];
                          if (!target) return;
                          renameRefs(
                            d,
                            "field",
                            fields.map((f) => f.id),
                            target.id,
                            id,
                          );
                          target.id = id;
                        })
                      }
                    />
                    <FieldTypeSelect
                      label={intl.formatMessage(messages.fieldType)}
                      value={field.type}
                      onChange={(next) =>
                        update(index, (f) => {
                          if (f.type === next) return;
                          f.type = next;
                          const config = initialConfig(next);
                          if (config) f.config = config;
                          else delete f.config;
                        })
                      }
                    />
                  </div>
                  <ConfigField
                    item={field}
                    onChange={(config) => update(index, (f) => (f.config = config))}
                  />
                  <RequiredField
                    value={field.required}
                    onChange={(required) => update(index, (f) => (f.required = required))}
                  />
                  <ShowIfField
                    value={field.showIf}
                    refs={conditionRefs(form, field.id, text)}
                    onChange={(showIf) =>
                      update(index, (f) => {
                        if (showIf) f.showIf = showIf;
                        else delete f.showIf;
                      })
                    }
                  />
                </ItemCard>
              );
            }}
          />
        )}
        <ProblemList
          problems={problemsAt(wizard.shown, "/structure/clinicalForm").filter(
            (p) => !/^\/structure\/clinicalForm\/[0-9]/.test(p.pointer),
          )}
        />
        <div className="flex flex-wrap items-end gap-2" data-guide="add-field">
          <FieldTypeSelect
            label={intl.formatMessage(messages.fieldType)}
            value={type}
            onChange={setType}
          />
          <Button onPress={add}>
            <Plus aria-hidden />
            <FormattedMessage {...messages.addField} />
          </Button>
        </div>
      </Section>
      {form.length > 0 && (
        <Section
          title={intl.formatMessage(messages.previewTitle)}
          guide="wizard-form-preview"
          help={<FormattedMessage {...messages.previewText} />}
        >
          <FieldRenderer
            fields={form}
            values={answers}
            onChange={(id, value) => setAnswers((current) => ({ ...current, [id]: value }))}
            registry={registry}
          />
        </Section>
      )}
    </>
  );
}

/** The clinical form fields of the published version, whose IDs stay as they are. */
function publishedFields(base: string | undefined): ReadonlySet<string> {
  const structure = base === undefined ? undefined : parseManifest(base)?.structure;
  const form = (structure as { clinicalForm?: unknown } | undefined)?.clinicalForm;
  return new Set(
    Array.isArray(form)
      ? form.flatMap((field: { id?: unknown }) => (typeof field.id === "string" ? [field.id] : []))
      : [],
  );
}

export function StructureStep({ wizard }: { wizard: WizardState }) {
  return (
    <div className="flex flex-col gap-4">
      <ReadOnly wizard={wizard} columns>
        <Timepoints wizard={wizard} />
        <RequiredSeries wizard={wizard} />
        <FormFields wizard={wizard} />
      </ReadOnly>
      <WorkspacePreview draft={readDraft(wizard.text)} />
    </div>
  );
}
