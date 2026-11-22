/**
 * What a worker's failure text is about, in the project's own words. The text is free prose that
 * names objects by ID (the export worker's `TrustError`s do); members know them by pseudonym.
 */
import type { ProjectIndex } from "../data/projectIndex.ts";

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/**
 * The patients, studies and series `text` names by ID, as "pseudonym › series": the most specific
 * name of each, in the order met. IDs the index does not hold are left out.
 */
export function namedIn(
  index: Pick<ProjectIndex, "patients" | "studies" | "series">,
  text: string,
): string[] {
  const names: string[] = [];
  for (const id of new Set(text.match(UUID) ?? [])) {
    const series = index.series.get(id);
    const study = index.studies.get(series?.studyId ?? id);
    const patient = index.patients.get(study?.patientId ?? id);
    if (!patient) continue;
    const name = series
      ? `${patient.meta.pseudonym} › ${series.meta.description ?? series.modality}`
      : patient.meta.pseudonym;
    if (!names.includes(name)) names.push(name);
  }
  // "CT-0001" says nothing beside "CT-0001 › Projection".
  return names.filter((name) => !names.some((other) => other.startsWith(`${name} › `)));
}
