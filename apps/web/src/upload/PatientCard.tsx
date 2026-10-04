/**
 * One patient of an upload plan: the real ID (kept on this device), the pseudonym the site
 * assigns, the series found in the files, and the clinical form.
 */
import type { FormField, ManifestModality } from "@yggdrasil/specs";
import { Badge, Button, TextField } from "@yggdrasil/ui";
import { Trash2 } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { registry } from "../plugins.ts";
import {
  effectiveForm,
  existingPatient,
  isAdded,
  type PlanPatient,
  type PlanProblemCode,
} from "./plan.ts";

const messages = defineMessages({
  realId: { id: "upload.patient.realId", defaultMessage: "Real patient ID" },
  realIdHelp: {
    id: "upload.patient.realIdHelp",
    defaultMessage: "Stays on this device: it goes only into the mapping file.",
  },
  noRealId: { id: "upload.patient.noRealId", defaultMessage: "The files name no patient." },
  pseudonym: { id: "upload.patient.pseudonym", defaultMessage: "Pseudonym" },
  existing: { id: "upload.patient.existing", defaultMessage: "Existing patient" },
  new: { id: "upload.patient.new", defaultMessage: "New patient" },
  formsOnly: { id: "upload.patient.formsOnly", defaultMessage: "No files: clinical form only." },
  form: { id: "upload.patient.form", defaultMessage: "Clinical form" },
  remove: { id: "upload.patient.remove", defaultMessage: "Remove" },
  missing: { id: "upload.patient.missing", defaultMessage: "Enter a pseudonym." },
  duplicate: {
    id: "upload.patient.duplicate",
    defaultMessage: "Another patient of this upload has this pseudonym.",
  },
  otherSite: {
    id: "upload.patient.otherSite",
    defaultMessage: "A patient of another site has this pseudonym.",
  },
});

const fromFilesMessage = defineMessage<{ id: string }>({
  id: "upload.patient.fromFiles",
  defaultMessage: "Real patient ID from the files: {id}",
});
const seriesMessage = defineMessage<{ label: string; modality: string; count: number }>({
  id: "upload.patient.series",
  defaultMessage: "{label} · {modality} · {count, plural, one {# file} other {# files}}",
});

const pseudonymErrors: Partial<Record<PlanProblemCode, keyof typeof messages>> = {
  "pseudonym-missing": "missing",
  "pseudonym-duplicate": "duplicate",
  "pseudonym-other-site": "otherSite",
};

export interface PatientCardProps {
  readonly patient: PlanPatient;
  readonly index: ProjectIndex;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly form: readonly FormField[];
  /** Problems of this patient to show (after an upload attempt). */
  readonly problems: readonly PlanProblemCode[];
  /** Applies a change to the patient as it is when the change lands (edits may arrive together). */
  readonly onChange: (update: (patient: PlanPatient) => PlanPatient) => void;
  readonly onRemove: () => void;
}

export function PatientCard({
  patient,
  index,
  entries,
  form,
  problems,
  onChange,
  onRemove,
}: PatientCardProps) {
  const intl = useIntl();
  const existing = existingPatient(index, patient.pseudonym);
  const pseudonymError = problems.map((code) => pseudonymErrors[code]).find(Boolean);
  const series = patient.studies.flatMap((study) => study.series);
  const fromFiles = !isAdded(patient);
  // The page passes the opened manifest: names it could not decrypt show the entry's ID.
  const name = (entry: ManifestModality | undefined, fallback: string) =>
    typeof entry?.name === "string" ? entry.name : fallback;

  return (
    <section
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
      data-guide="upload-patient"
      aria-label={patient.pseudonym || intl.formatMessage(messages.new)}
    >
      <div className="flex flex-wrap items-end gap-3">
        {fromFiles && patient.sourceId ? (
          <p className="min-w-0 flex-1 text-sm" data-guide="upload-real-id">
            <FormattedMessage {...fromFilesMessage} values={{ id: patient.sourceId }} />
            <span className="block text-xs text-fg-muted">
              <FormattedMessage {...messages.realIdHelp} />
            </span>
          </p>
        ) : (
          <TextField
            className="min-w-48 flex-1"
            label={intl.formatMessage(messages.realId)}
            description={intl.formatMessage(fromFiles ? messages.noRealId : messages.realIdHelp)}
            value={patient.sourceId}
            onChange={(sourceId) => onChange((current) => ({ ...current, sourceId }))}
            mono
            data-guide="upload-real-id"
          />
        )}
        <TextField
          className="min-w-48 flex-1"
          label={intl.formatMessage(messages.pseudonym)}
          value={patient.pseudonym}
          onChange={(pseudonym) => onChange((current) => ({ ...current, pseudonym }))}
          isRequired
          isInvalid={!!pseudonymError}
          errorMessage={pseudonymError && intl.formatMessage(messages[pseudonymError])}
          mono
          data-guide="upload-pseudonym"
        />
        {patient.pseudonym.trim() && (
          <Badge tone={existing ? "info" : "neutral"} data-guide="upload-patient-match">
            <FormattedMessage {...(existing ? messages.existing : messages.new)} />
          </Badge>
        )}
        {!fromFiles && (
          <Button variant="ghost" onPress={onRemove} data-guide="upload-remove-patient">
            <Trash2 aria-hidden />
            <FormattedMessage {...messages.remove} />
          </Button>
        )}
      </div>
      {series.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm" data-guide="upload-patient-series">
          {series.map(({ key, scanned }) => (
            <li key={key}>
              {intl.formatMessage(seriesMessage, {
                label: scanned.label,
                modality: name(entries.get(scanned.modality), scanned.modality),
                count: scanned.assets.length,
              })}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.formsOnly} />
        </p>
      )}
      {form.length > 0 && (
        <fieldset className="flex flex-col gap-2" data-guide="upload-form">
          <legend className="mb-2 text-sm font-medium">
            <FormattedMessage {...messages.form} />
          </legend>
          <FieldRenderer
            fields={form}
            values={effectiveForm(patient, index)}
            onChange={(id, value) =>
              onChange((current) => ({
                ...current,
                form: { ...effectiveForm(current, index), [id]: value },
                formEdited: true,
              }))
            }
            registry={registry}
            density="compact"
            showMissing={problems.includes("form")}
          />
        </fieldset>
      )}
    </section>
  );
}
