/**
 * What a job reads, as the triggering client works it out to grant exactly those keys
 * (architecture §12; the server's definition is `ygg_api.processors.inputs.collect`, which
 * refuses grants that miss an input or add another object). For each target at the descriptor's
 * level: the target, its live studies and series (series of the descriptor's modalities only),
 * those series' complete source assets, and the annotations the descriptor requires (its
 * statuses, `accepted` by default) at their current revision with the derived assets they
 * reference. Rows come from the API, which lists only what the member may see; each listed row
 * must also name the parent it was listed under, so a listing cannot widen what is granted.
 */
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { fromBase64 } from "../crypto/keys.ts";
import type { ObjectKeyRef } from "../crypto/service.ts";

export type TargetKind = "patient" | "study" | "series";

export interface JobTarget {
  readonly kind: TargetKind;
  readonly id: string;
}

type Stored = { epoch: number; keyMode: "derived" | "sealed"; sealedKey?: string | null };

function refOf(id: string, stored: Stored): ObjectKeyRef {
  return {
    id,
    epoch: stored.epoch,
    keyMode: stored.keyMode,
    ...(stored.sealedKey && { sealedKey: fromBase64(stored.sealedKey) }),
  };
}

/** A required annotation the targets lack (the server's `missing-annotation`). */
export class MissingAnnotation extends Error {
  readonly type: string;
  constructor(type: string) {
    super(`a target has no ${type} annotation the processor needs`);
    this.type = type;
  }
}

const PAGE = 1000;

async function pages<T>(
  list: (cursor: string | undefined) => Promise<{ items: T[]; next?: string | null }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    items.push(...page.items);
    cursor = page.next ?? undefined;
  } while (cursor);
  return items;
}

const live = <T extends { deletedAt?: string | null }>(rows: T[]) =>
  rows.filter((row) => !row.deletedAt);

async function target(projectId: string, { kind, id }: JobTarget) {
  const project_id = projectId;
  if (kind === "patient") {
    return unwrap(
      await api.GET("/v1/projects/{project_id}/patients/{patient_id}", {
        params: { path: { project_id, patient_id: id } },
      }),
    );
  }
  if (kind === "study") {
    return unwrap(
      await api.GET("/v1/projects/{project_id}/studies/{study_id}", {
        params: { path: { project_id, study_id: id } },
      }),
    );
  }
  return unwrap(
    await api.GET("/v1/projects/{project_id}/series/{series_id}", {
      params: { path: { project_id, series_id: id } },
    }),
  );
}

async function studiesOf(projectId: string, patientId: string) {
  return live(
    await pages((cursor) =>
      api
        .GET("/v1/projects/{project_id}/studies", {
          params: { path: { project_id: projectId }, query: { patientId, cursor, limit: PAGE } },
        })
        .then(unwrap),
    ),
  ).filter((study) => study.patientId === patientId);
}

async function seriesOf(projectId: string, studyId: string) {
  return live(
    await pages((cursor) =>
      api
        .GET("/v1/projects/{project_id}/series", {
          params: { path: { project_id: projectId }, query: { studyId, cursor, limit: PAGE } },
        })
        .then(unwrap),
    ),
  ).filter((series) => series.studyId === studyId);
}

async function assetsOf(projectId: string, seriesId: string) {
  return live(
    await pages((cursor) =>
      api
        .GET("/v1/projects/{project_id}/assets", {
          params: { path: { project_id: projectId }, query: { seriesId, cursor, limit: PAGE } },
        })
        .then(unwrap),
    ),
  ).filter(
    (asset) => asset.seriesId === seriesId && asset.state === "complete" && asset.role === "source",
  );
}

async function annotationsIn(projectId: string, target: JobTarget, patientId: string) {
  const query =
    target.kind === "series"
      ? { seriesId: target.id }
      : { patientId: target.kind === "patient" ? target.id : patientId };
  const rows = live(
    await pages((cursor) =>
      api
        .GET("/v1/projects/{project_id}/annotations", {
          params: { path: { project_id: projectId }, query: { ...query, cursor, limit: PAGE } },
        })
        .then(unwrap),
    ),
  );
  // Only what lies in the target, whatever the listing returned.
  const inside = {
    patient: (row: (typeof rows)[number]) => row.patientId === target.id,
    study: (row: (typeof rows)[number]) => row.studyId === target.id,
    series: (row: (typeof rows)[number]) => row.seriesId === target.id,
  }[target.kind];
  return rows.filter(inside);
}

/** The key of every object a job of `descriptor` reads on `targets`. */
export async function jobInputs(
  projectId: string,
  descriptor: ProcessorDescriptor,
  targets: readonly JobTarget[],
): Promise<ObjectKeyRef[]> {
  const modalities = new Set(descriptor.inputs.modalities);
  const required = descriptor.inputs.annotations ?? [];
  const refs = new Map<string, ObjectKeyRef>();
  const add = (id: string, stored: Stored) => refs.set(id, refOf(id, stored));
  for (const job of targets) {
    const row = await target(projectId, job);
    add(row.id, row.encMeta);
    let series: Schemas["SeriesOut"][] = [];
    let patientId = row.id;
    if (job.kind === "series") series = [row as Schemas["SeriesOut"]];
    else {
      const studies =
        job.kind === "study" ? [row as Schemas["StudyOut"]] : await studiesOf(projectId, row.id);
      if (job.kind === "study") patientId = (row as Schemas["StudyOut"]).patientId;
      for (const study of studies) {
        if (job.kind === "patient") add(study.id, study.encMeta);
        series.push(
          ...(await seriesOf(projectId, study.id)).filter((s) => modalities.has(s.plugin)),
        );
      }
    }
    for (const one of series) {
      if (job.kind !== "series") add(one.id, one.encMeta);
      for (const asset of await assetsOf(projectId, one.id)) add(asset.id, asset.encMeta);
    }
    if (required.length === 0) continue;
    const annotations = await annotationsIn(projectId, job, patientId);
    for (const requirement of required) {
      const statuses: readonly string[] = requirement.status ?? ["accepted"];
      const found = annotations.filter(
        (a) => a.type === requirement.type && statuses.includes(a.status),
      );
      if (found.length === 0) throw new MissingAnnotation(requirement.type);
      for (const annotation of found) {
        add(annotation.id, annotation.payload);
        for (const assetId of annotation.assets) {
          const asset = unwrap(
            await api.GET("/v1/projects/{project_id}/assets/{asset_id}", {
              params: { path: { project_id: projectId, asset_id: assetId } },
            }),
          );
          // Derived assets are filed under the series of the annotation's target.
          const filed = asset.seriesId === annotation.seriesId;
          if (filed && asset.state === "complete" && !asset.deletedAt) add(asset.id, asset.encMeta);
        }
      }
    }
  }
  return [...refs.values()];
}
