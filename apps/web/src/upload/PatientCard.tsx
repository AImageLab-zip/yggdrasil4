/**
 * One patient of an upload plan: the real ID (kept on this device), the pseudonym the site
 * assigns or the project's pattern generates, the series found in the files, and the clinical
 * form.
 */
import type { FormField, ManifestModality, Structure } from "@yggdrasil/specs";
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
import { StudyAssignment } from "./StudyAssignment.tsx";

const messages = defineMessages({
  realId: { id: "upload.patient.realId", defaultMessage: "Real patient ID" },
  realIdHelp: {
    id: "upload.patient.realIdHelp",
    defaultMessage: "Stays on this device.",
  },
  noRealId: { id: "upload.patient.noRealId", defaultMessage: "No patient in the files." },
  pseudonym: { id: "upload.patient.pseudonym", defaultMessage: "Pseudonym" },
  generated: {
    id: "upload.patient.generated",
    defaultMessage: "Generated. Editable.",
  },
  existing: { id: "upload.patient.existing", defaultMessage: "Existing patient" },
  new: { id: "upload.patient.new", defaultMessage: "New patient" },
  formsOnly: { id: "upload.patient.formsOnly", defaultMessage: "Clinical form only." },
  form: { id: "upload.patient.form", defaultMessage: "Clinical form" },
  remove: { id: "upload.patient.remove", defaultMessage: "Remove" },
  missing: { id: "upload.patient.missing", defaultMessage: "Enter a pseudonym." },
  duplicate: {
    id: "upload.patient.duplicate",
    defaultMessage: "Pseudonym already used in this upload.",
  },
  otherSite: {
    id: "upload.patient.otherSite",
    defaultMessage: "Pseudonym used at another site.",
  },
  dicom: {
    id: "upload.patient.dicomPseudonym",
    defaultMessage: "Max 64 characters; no \\, ^, = or edge spaces.",
  },
});

const fromFilesMessage = defineMessage<{ id: string }>({
  id: "upload.patient.fromFiles",
  defaultMessage: "Real ID from files: {id}",
});

const pseudonymErrors: Partial<Record<PlanProblemCode, keyof typeof messages>> = {
  "pseudonym-missing": "missing",
  "pseudonym-duplicate": "duplicate",
  "pseudonym-other-site": "otherSite",
  "pseudonym-dicom": "dicom",
};

export interface PatientCardProps {
  readonly patient: PlanPatient;
  readonly index: ProjectIndex;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly structure: Structure | undefined;
  readonly form: readonly FormField[];
  /** Problems of this patient to show (after an upload attempt). */
  readonly problems: readonly PlanProblemCode[];
  /** Applies a change to the patient as it is when the change lands (edits may arrive together). */
  readonly onChange: (update: (patient: PlanPatient) => PlanPatient) => void;
  readonly onRemove: () => void;
  /** The pseudonym field lost focus: its problems show from then on. */
  readonly onPseudonymBlur?: () => void;
}

export function PatientCard({
  patient,
  index,
  entries,
  structure,
  form,
  problems,
  onChange,
  onRemove,
  onPseudonymBlur,
}: PatientCardProps) {
  const intl = useIntl();
  const existing = existingPatient(index, patient.pseudonym);
  const pseudonymError = problems.map((code) => pseudonymErrors[code]).find(Boolean);
  const fromFiles = !isAdded(patient);

  return (
    <section
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
      data-guide="upload-patient"
      aria-label={patient.pseudonym || intl.formatMessage(messages.new)}
    >
      <div className="flex flex-wrap items-start gap-3">
        {fromFiles && patient.sourceId ? (
          <p className="min-w-48 flex-1 break-words text-sm" data-guide="upload-real-id">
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
          description={
            patient.pseudonymSource === "generated"
              ? intl.formatMessage(messages.generated)
              : undefined
          }
          onChange={(pseudonym) =>
            onChange((current) => ({ ...current, pseudonym, pseudonymSource: "typed" }))
          }
          isRequired
          maxLength={64}
          onBlur={onPseudonymBlur}
          isInvalid={!!pseudonymError}
          errorMessage={pseudonymError && intl.formatMessage(messages[pseudonymError])}
          mono
          data-guide="upload-pseudonym"
        />
        {patient.pseudonym.trim() && (
          <Badge
            tone={existing ? "info" : "neutral"}
            className="self-center"
            data-guide="upload-patient-match"
          >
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
      {patient.studies.length > 0 ? (
        <div className="flex flex-col gap-2">
          {patient.studies.map((study, i) => (
            <StudyAssignment
              key={study.key}
              study={study}
              n={i + 1}
              entries={entries}
              structure={structure}
              onChange={(update) =>
                onChange((current) => ({
                  ...current,
                  studies: current.studies.map((s) => (s.key === study.key ? update(s) : s)),
                }))
              }
              patient={patient}
              onPatientChange={onChange}
            />
          ))}
        </div>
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
