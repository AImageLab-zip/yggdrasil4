/**
 * An example patient on an empty upload page, shown while the guide runs (WP-77): the upload
 * tour can then point at what appears only once files are scanned (the pseudonym, the clinical
 * form, the timepoint and each series' modality). It is made up in the page, from the manifest
 * alone, and nothing of it is kept or uploaded.
 */
import type { FormField, ManifestModality, Structure } from "@yggdrasil/specs";
import { useMemo } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { registry } from "../plugins.ts";
import { PatientCard } from "./PatientCard.tsx";
import type { PlanPatient, PlanSeries } from "./plan.ts";

const messages = defineMessages({
  note: {
    id: "upload.example.note",
    defaultMessage: "Example: scanned files appear like this. It goes away when the guide ends.",
  },
  sourceId: { id: "upload.example.sourceId", defaultMessage: "EXAMPLE-001" },
  series: { id: "upload.example.series", defaultMessage: "Example series" },
});

/** Pseudonym of the example; sites choose their own codes. */
const EXAMPLE_PSEUDONYM = "EX-0001";

/** The example patient: one study, at the first timepoint, with a series per imaging entry. */
export function examplePatient(
  entries: ReadonlyMap<string, ManifestModality>,
  structure: Structure | undefined,
  label: { sourceId: string; series: string },
): PlanPatient {
  const imaging = [...entries.values()].filter(
    (entry) => (registry.modality(entry.plugin)?.descriptor.formats.length ?? 0) > 0,
  );
  const ids = imaging.map((entry) => entry.id);
  const series = imaging.map(
    (entry): PlanSeries => ({
      key: `example ${entry.id}`,
      plugin: entry.plugin,
      scanned: {
        key: entry.id,
        patient: label.sourceId,
        study: "example",
        modality: entry.id,
        entries: ids,
        ...(entry.sequences?.[0] && { sequence: entry.sequences[0].id }),
        format: registry.modality(entry.plugin)?.descriptor.formats[0]?.id ?? "",
        assets: [[0], [1], [2]],
        bytes: 0,
        label: label.series,
        riskFlags: [],
      },
      modality: entry.id,
      ...(entry.sequences?.[0] && { sequence: entry.sequences[0].id }),
      excluded: false,
      confirmed: false,
    }),
  );
  const timepoint = structure?.timepoints?.[0]?.id;
  return {
    key: `file:${label.sourceId}`,
    sourceId: label.sourceId,
    pseudonym: EXAMPLE_PSEUDONYM,
    form: {},
    formEdited: false,
    studies:
      series.length > 0
        ? [{ key: "example", series, ...(timepoint !== undefined && { timepoint }) }]
        : [],
  };
}

const ignore = () => {};

export interface ExamplePatientProps {
  readonly index: ProjectIndex;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly structure: Structure | undefined;
  readonly form: readonly FormField[];
}

export function ExamplePatient({ index, entries, structure, form }: ExamplePatientProps) {
  const intl = useIntl();
  const patient = useMemo(
    () =>
      examplePatient(entries, structure, {
        sourceId: intl.formatMessage(messages.sourceId),
        series: intl.formatMessage(messages.series),
      }),
    [entries, structure, intl],
  );
  return (
    <div className="flex flex-col gap-2" data-guide="upload-example">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.note} />
      </p>
      <PatientCard
        patient={patient}
        index={index}
        entries={entries}
        structure={structure}
        form={form}
        problems={[]}
        onChange={ignore}
        onRemove={ignore}
      />
    </div>
  );
}
