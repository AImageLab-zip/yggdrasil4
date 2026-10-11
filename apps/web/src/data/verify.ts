/**
 * Rows the server answers, held to what was asked (review findings G2-M1, G2-M2, G2-M3).
 *
 * A row's `enc_meta` is bound to its own ID and its parent (YGG1 1.1 §4.1), so a row opened in
 * the worker against an ID and a parent is the one its writer sealed there. That only holds when
 * the ID and the parent come from the reader: a row the server substituted for the one asked
 * opens fine against its own ID, and one listed under another parent opens fine against its own
 * parent column. Every reader that grants, shows or binds a row therefore takes the ID it asked
 * for (`fetchRow`) and the parent it listed under (`underParent`), never the response's.
 */
import { api, type Schemas, unwrap } from "../api/client.ts";
import type { RowKind } from "../crypto/service.ts";

/** The kind of each kind's parent (`null`: patients have none). */
export const PARENT_KIND: Readonly<Record<RowKind, RowKind | null>> = {
  patient: null,
  study: "patient",
  series: "study",
  asset: "series",
};

export interface RowsOf {
  patient: Schemas["PatientOut"];
  study: Schemas["StudyOut"];
  series: Schemas["SeriesOut"];
  asset: Schemas["AssetOut"];
}

/** The parent a row's plaintext column names: the server's word, until opened against it. */
export function parentColumn<K extends RowKind>(kind: K, row: RowsOf[K]): string | null {
  if (kind === "study") return (row as RowsOf["study"]).patientId;
  if (kind === "series") return (row as RowsOf["series"]).studyId;
  if (kind === "asset") {
    // An attachment of a study or a patient is filed under that row (WP-84).
    const asset = row as RowsOf["asset"];
    return asset.seriesId ?? asset.studyId ?? asset.patientId;
  }
  return null;
}

/** The server answered a request for one row with another (`code`: a left-out reason). */
export class SubstitutedRow extends Error {
  readonly code = "substituted-row";
  constructor(
    readonly kind: string,
    readonly asked: string,
    readonly answered: string,
  ) {
    super(`asked for ${kind} ${asked}, the server answered ${answered}`);
  }
}

/** Refuses a single-row answer that is not the row asked for. */
export function checkId<T extends { id: string }>(kind: string, asked: string, row: T): T {
  if (row.id !== asked) throw new SubstitutedRow(kind, asked, row.id);
  return row;
}

/**
 * Row `id` of `kind` as the server has it now, refused (`SubstitutedRow`) when the server answers
 * with another row. Its parent column is still the server's word: open it against the parent the
 * reader expects, or against the column and then check the chain.
 */
export async function fetchRow<K extends RowKind>(
  projectId: string,
  kind: K,
  id: string,
): Promise<RowsOf[K]> {
  const project_id = projectId;
  let row: { id: string };
  if (kind === "patient") {
    row = unwrap(
      await api.GET("/v1/projects/{project_id}/patients/{patient_id}", {
        params: { path: { project_id, patient_id: id } },
      }),
    );
  } else if (kind === "study") {
    row = unwrap(
      await api.GET("/v1/projects/{project_id}/studies/{study_id}", {
        params: { path: { project_id, study_id: id } },
      }),
    );
  } else if (kind === "series") {
    row = unwrap(
      await api.GET("/v1/projects/{project_id}/series/{series_id}", {
        params: { path: { project_id, series_id: id } },
      }),
    );
  } else {
    row = unwrap(
      await api.GET("/v1/projects/{project_id}/assets/{asset_id}", {
        params: { path: { project_id, asset_id: id } },
      }),
    );
  }
  return checkId(kind, id, row) as RowsOf[K];
}

/**
 * The rows of a listing asked for under `parentId` whose parent column agrees. Open the kept
 * ones against `parentId` itself (not their column): a row whose writer sealed it elsewhere then
 * fails to open, whatever the column says.
 */
export function underParent<K extends RowKind, T extends RowsOf[K]>(
  kind: K,
  rows: readonly T[],
  parentId: string,
): T[] {
  return rows.filter((row) => parentColumn(kind, row) === parentId);
}
