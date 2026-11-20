/**
 * Files the project may already hold, found in the browser before an upload (no server-side
 * mapping: the real IDs never leave the device, and the server learns nothing from the check).
 *
 * DICOM instances are known exactly: their SOP Instance UIDs are remapped with the project's
 * `deid-uid` secret, the same for every upload, and every stored asset's encrypted metadata holds
 * its remapped UID. So the plan's instances, remapped (`IngestHost.identify`), are compared with
 * those of the stored series of the same modality entry and plugin that could hold them. Other
 * formats keep no identity in their metadata: for them, a patient the project already has with a
 * series of the same entry, plugin and number of files is only reported as similar.
 */
import type { ProjectIndex, SeriesEntry } from "../data/projectIndex.ts";
import { existingPatient, included, type PlanPatient, type PlanSeries } from "./plan.ts";

export interface Duplicate {
  /** The pseudonym of the stored patient holding it. */
  readonly pseudonym: string;
  /** That patient is the one the plan uploads the series to: a resume, not a copy. */
  readonly samePatient: boolean;
  /** The stored series holds some of the very instances (DICOM); else only a similar series. */
  readonly exact: boolean;
}

export interface DuplicateSources {
  /** The remapped SOP Instance UID of each asset of a DICOM series, when known. */
  readonly identify: (
    series: PlanSeries,
    patient: PlanPatient,
  ) => Promise<readonly (string | null)[]>;
  /** The remapped SOP Instance UIDs of a stored series' assets. */
  readonly storedUids: (seriesId: string) => Promise<readonly string[]>;
}

/** The stored series of the same modality entry and plugin as `series`, with their patient. */
function candidates(index: ProjectIndex, series: PlanSeries): SeriesEntry[] {
  return [...index.series.values()].filter(
    (row) => row.modality === series.modality && row.plugin === series.plugin && row.assetCount > 0,
  );
}

function patientOf(index: ProjectIndex, row: SeriesEntry) {
  const study = index.studies.get(row.studyId);
  return study ? index.patients.get(study.patientId) : undefined;
}

/**
 * The plan series (by plan key) the project may already hold. Stored series are read at most
 * once each; for DICOM, only those whose patient is the plan patient's or whose file count
 * matches are read, so the check stays proportionate on large projects.
 */
export async function findDuplicates(
  patients: readonly PlanPatient[],
  index: ProjectIndex,
  sources: DuplicateSources,
): Promise<Map<string, Duplicate>> {
  const found = new Map<string, Duplicate>();
  const stored = new Map<string, Promise<ReadonlySet<string>>>();
  const uidsOf = (id: string) => {
    let uids = stored.get(id);
    if (!uids) {
      uids = sources.storedUids(id).then((list) => new Set(list));
      stored.set(id, uids);
    }
    return uids;
  };
  for (const patient of patients) {
    const target = existingPatient(index, patient.pseudonym);
    for (const series of patient.studies.flatMap(included)) {
      const rows = candidates(index, series);
      if (rows.length === 0) continue;
      if (series.scanned.format === "dicom") {
        const wanted = (await sources.identify(series, patient)).filter(
          (uid): uid is string => !!uid,
        );
        if (wanted.length === 0) continue;
        for (const row of rows) {
          const owner = patientOf(index, row);
          if (!owner) continue;
          const samePatient = owner.id === target?.id;
          if (!samePatient && row.assetCount !== series.scanned.assets.length) continue;
          const held = await uidsOf(row.id);
          if (wanted.some((uid) => held.has(uid))) {
            found.set(series.key, { pseudonym: owner.meta.pseudonym, samePatient, exact: true });
            break;
          }
        }
      } else if (target) {
        const similar = rows.some(
          (row) =>
            patientOf(index, row)?.id === target.id &&
            row.assetCount === series.scanned.assets.length,
        );
        if (similar) {
          found.set(series.key, {
            pseudonym: target.meta.pseudonym,
            samePatient: true,
            exact: false,
          });
        }
      }
    }
  }
  return found;
}

/**
 * The plan with each copy of stored files (another patient's, found exactly) left out: the
 * uploader includes it again only on purpose. A resume into the same patient stays in, since
 * only its missing instances are sent.
 */
export function leaveOutCopies(
  patients: readonly PlanPatient[],
  duplicates: ReadonlyMap<string, Duplicate>,
): PlanPatient[] {
  return patients.map((patient) => ({
    ...patient,
    studies: patient.studies.map((study) => ({
      ...study,
      series: study.series.map((series) => {
        const duplicate = duplicates.get(series.key);
        return duplicate?.exact && !duplicate.samePatient ? { ...series, excluded: true } : series;
      }),
    })),
  }));
}
