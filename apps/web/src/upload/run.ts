/**
 * The upload orchestrator (spec §7 step 7): writes each plan patient, then de-identifies,
 * encrypts and uploads its series, two series at a time.
 *
 * Every row gets its client UUIDv7 once (`UploadRun`), so creating it again after an
 * interruption returns the same row. Assets go in batches; a batch keeps its sealed sources in
 * memory until it is complete, so resuming sends the same bytes under the same IDs and skips
 * parts already stored. Plaintext never outlives its batch.
 *
 * Assets are known by their identity (WP-71): a DICOM instance's SOP Instance UID once remapped,
 * else the SHA-256 of its prepared bytes. The run's state without plaintext (`snapshot`) is kept
 * in the encrypted draft store (`resume.ts`), so after a reload or a crash the same files, picked
 * again, map to the rows and assets already written and only the others are uploaded.
 */
import { dicomVolume, splitVolumes } from "@yggdrasil/cornerstone/geometry";
import { readVolumeLayout } from "@yggdrasil/cornerstone/volume-file";
import { uuidv7 } from "@yggdrasil/crypto";
import { importUidKey, patientDateShift } from "@yggdrasil/deid";
import { encodePng, thumbnailOf } from "@yggdrasil/ingest/thumbnail";
import type { IngestContext } from "@yggdrasil/plugin-api";
import type {
  AssetMeta,
  ManifestModality,
  PatientMeta,
  SeriesMeta,
  Structure,
  StudyMeta,
  VolumeGeometry,
} from "@yggdrasil/specs";
import { ApiError, api, unwrap } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { type UploadSource, uploadAssets } from "./client.ts";
import type { IngestHost } from "./ingest.ts";
import {
  existingPatient,
  hasSeries,
  included,
  type PlanPatient,
  type PlanSeries,
  type PlanStudy,
} from "./plan.ts";
import { isAbort, withRetry } from "./retry.ts";
import { sealAssetSource, sealMeta } from "./sealing.ts";
import { completionFlags, type StudyShape } from "./structure.ts";

/** Series uploaded at once. */
const SERIES_AT_ONCE = 2;
/** A batch of assets: at most this many, and stops growing past this many plaintext bytes. */
const BATCH_ASSETS = 32;
const BATCH_BYTES = 64 * 1024 * 1024;

export type SeriesState = "waiting" | "preparing" | "uploading" | "done" | "failed";

export interface SeriesProgress {
  readonly state: SeriesState;
  readonly assets: number;
  readonly complete: number;
  /** Progress from 0 to 1, counting the bytes stored of assets in flight. */
  readonly fraction: number;
  readonly error?: unknown;
}

export type PatientState = "waiting" | "writing" | "done" | "failed";

export interface RunEvents {
  readonly onSeries?: (key: string, progress: SeriesProgress) => void;
  readonly onPatient?: (key: string, state: PatientState, error?: unknown) => void;
}

export interface RunDeps {
  readonly projectId: string;
  readonly siteId: string;
  /** Manifest modality entries by ID. */
  readonly entries: ReadonlyMap<string, ManifestModality>;
  /** The manifest's structure: required series decide patients' completion flags. */
  readonly structure?: Structure;
  /** The decrypted index: existing patients by pseudonym, and their studies' ordinals. */
  readonly index: ProjectIndex;
  readonly host: IngestHost;
  /** The project's `deid-uid` secret. */
  readonly uidSecret: Uint8Array;
  /** Re-reads the project's log and wrap after the server answered `stale-epoch`. */
  readonly refreshKeys: () => Promise<void>;
  /**
   * Called once the run is over with the series it finished that no earlier call named: the
   * on-upload trigger creates processors' jobs for them (spec §10). Its failures are its own.
   */
  readonly onUploaded?: (series: readonly UploadedSeries[]) => Promise<void>;
  /**
   * Keeps the run's {@link UploadRun.snapshot} (and the plan) to resume after a reload. Awaited
   * once the rows' IDs are assigned and before each batch is uploaded, so nothing is written to
   * the server under an ID the kept state does not know.
   */
  readonly save?: () => Promise<void>;
  /** The run's state changed (an asset completed, a row was written): save it soon. */
  readonly changed?: () => void;
}

/** A series whose assets are all uploaded, with the rows it lies in. */
export interface UploadedSeries {
  readonly patientId: string;
  readonly studyId: string;
  readonly seriesId: string;
  readonly plugin: string;
}

/** What a series' geometry needs to know of one of its sealed assets. */
export interface SealedMeta {
  readonly id: string;
  readonly meta: AssetMeta;
  readonly volume?: VolumeGeometry;
  /** How many volumes the file holds: a 4D NIfTI file's (volume-v1.md §7). */
  readonly volumes?: number;
}

/**
 * The canonical geometry of a de-identified NIfTI or NRRD file, from its header alone
 * (specs/geometry/volume-v1.md §4, §5), and how many volumes it holds (a 4D NIfTI file's, §7);
 * none for other formats, and for files that are not v1 volumes (sheared, a datatype or space the
 * viewer does not read).
 */
async function fileGeometry(
  bytes: ArrayBuffer,
  meta: AssetMeta,
): Promise<Pick<SealedMeta, "volume" | "volumes">> {
  if (meta.format !== "nifti" && meta.format !== "nrrd") return {};
  try {
    const { geometry, volumes } = await readVolumeLayout(new Uint8Array(bytes), meta.format);
    return { volume: geometry, ...(volumes > 1 ? { volumes } : {}) };
  } catch {
    return {};
  }
}

type SeriesVolumes = NonNullable<SeriesMeta["volumes"]>;

/** At most this many volumes are listed in a series' metadata (`volumes` in entity-meta-v1). */
const MAX_VOLUMES = 4096;

/**
 * A series' canonical geometry and its volumes (volume-v1.md §3, §7): a DICOM volume's, or volume
 * 0's of a series that holds several, once every instance's metadata is known; or the header's
 * of a series' one NIfTI or NRRD file, with a 4D file's volumes.
 */
export function seriesLayout(
  metas: readonly SealedMeta[],
): Pick<SeriesMeta, "geometry" | "volumes"> {
  const [only] = metas;
  if (metas.length > 0 && metas.every((m) => m.meta.dicom)) {
    const volume = dicomVolume(metas);
    if (volume.ok) return { geometry: volume.geometry };
    const volumes = splitVolumes(metas);
    if (!volumes || volumes.length > MAX_VOLUMES) return {};
    const first = dicomVolume(volumes[0]?.assets ?? []);
    return {
      ...(first.ok ? { geometry: first.geometry } : {}),
      // splitVolumes gives two or more.
      volumes: volumes.map(({ key }) => key) as SeriesVolumes,
    };
  }
  if (metas.length === 1 && only?.volume) {
    const count = only.volumes ?? 1;
    return {
      geometry: only.volume,
      ...(count > 1 && count <= MAX_VOLUMES
        ? { volumes: Array.from({ length: count }, (_, index) => ({ index })) as SeriesVolumes }
        : {}),
    };
  }
  return {};
}

/** A batch in flight: its asset indices, their keys (`<series key>#<identity>`) and sources. */
interface Batch {
  readonly indices: readonly number[];
  readonly keys: readonly string[];
  readonly sources: readonly UploadSource[];
}

/** An asset's identity: its remapped SOP Instance UID, else the SHA-256 of its plaintext. */
export async function assetIdentity(bytes: ArrayBuffer, meta: AssetMeta): Promise<string> {
  const uid = meta.dicom?.sopInstanceUid;
  if (uid) return `uid:${uid}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** What `UploadRun.snapshot` keeps: JSON, no plaintext and no keys. */
export interface RunSnapshot {
  readonly v: 1;
  readonly ids: readonly (readonly [string, string])[];
  readonly written: readonly string[];
  readonly complete: readonly string[];
  readonly finished: readonly string[];
  readonly completion: readonly (readonly [string, Record<string, boolean>])[];
  readonly assetMetas: readonly (readonly [string, SealedMeta])[];
  readonly assetIds: readonly (readonly [string, string])[];
  readonly pending: readonly (readonly [string, string])[];
  readonly uploaded: readonly (readonly [string, UploadedSeries])[];
  readonly announced: readonly string[];
}

/** What an upload has written so far; keep it to resume. */
export class UploadRun {
  /** Row IDs by plan key, assigned once. */
  private readonly ids = new Map<string, string>();
  /** Plan keys of rows written (and of patients whose form was rewritten). */
  readonly written = new Set<string>();
  /** Complete assets, as `<series key>#<identity>` ({@link assetIdentity}). */
  readonly complete = new Set<string>();
  /** The batch in flight of each series. */
  readonly batches = new Map<string, Batch>();
  /** Multipart parts stored, by asset ID (`UploadOptions.parts`). */
  readonly parts = new Map<string, Set<number>>();
  /** Series whose assets are all complete. */
  readonly finished = new Set<string>();
  /** Completion flags written, by patient row ID. */
  readonly completion = new Map<string, Record<string, boolean>>();
  /**
   * The ID and metadata of each asset sealed, as `<series key>#<identity>`, with the canonical
   * geometry its header gives when it is a NIfTI or NRRD volume.
   */
  readonly assetMetas = new Map<string, SealedMeta>();
  /** The ID of each asset sealed, as `<series key>#<identity>`; kept when the metadata is dropped. */
  readonly assetIds = new Map<string, string>();
  /**
   * Assets sealed in batches whose sources are gone (a Lock, a reload), by key: before resuming,
   * those the server holds complete count as complete, and the others are tombstoned and go
   * again under new IDs.
   */
  readonly pending = new Map<string, string>();
  /** Series finished, by plan key, and whether `onUploaded` has named them. */
  readonly uploaded = new Map<string, UploadedSeries>();
  readonly announced = new Set<string>();
  /** The identity of asset `<series key>@<index>` in this page's files; never kept. */
  readonly identities = new Map<string, string>();
  /** Series whose assets' identities were asked of the ingest (`IngestHost.identify`). */
  readonly identified = new Set<string>();

  /**
   * Drops everything that holds plaintext (the keys are being locked): the batches in flight,
   * whose sealed sources keep the de-identified bytes, and the assets' metadata. Resuming
   * settles the dropped batches' assets with the server and prepares the others again from the
   * files; complete assets whose metadata a series still needs are read again for it.
   */
  dropPlaintext(): void {
    this.dropBatches();
    this.assetMetas.clear();
  }

  /** Moves the batches in flight to `pending`: their sources are dropped. */
  private dropBatches(): void {
    for (const batch of this.batches.values()) {
      batch.sources.forEach((source, i) => {
        const key = batch.keys[i];
        if (key !== undefined && !this.complete.has(key)) this.pending.set(key, source.slot.id);
        this.parts.delete(source.slot.id);
      });
    }
    this.batches.clear();
  }

  /** The files were scanned again: assets' indices may have changed. */
  forgetIdentities(): void {
    this.identities.clear();
    this.identified.clear();
  }

  id(key: string): string {
    let id = this.ids.get(key);
    if (!id) {
      id = uuidv7();
      this.ids.set(key, id);
    }
    return id;
  }

  /** The run as JSON to keep: batches in flight count as pending, since their sources are not kept. */
  snapshot(): RunSnapshot {
    const pending = new Map(this.pending);
    for (const batch of this.batches.values()) {
      batch.sources.forEach((source, i) => {
        const key = batch.keys[i];
        if (key !== undefined && !this.complete.has(key)) pending.set(key, source.slot.id);
      });
    }
    const metas = [...this.assetMetas].filter(
      ([key]) => this.complete.has(key) || pending.has(key),
    );
    return {
      v: 1,
      ids: [...this.ids],
      written: [...this.written],
      complete: [...this.complete],
      finished: [...this.finished],
      completion: [...this.completion],
      assetMetas: metas,
      assetIds: [...this.assetIds],
      pending: [...pending],
      uploaded: [...this.uploaded],
      announced: [...this.announced],
    };
  }

  /** A run continued from its {@link snapshot}. */
  static restore(snapshot: RunSnapshot): UploadRun {
    const run = new UploadRun();
    for (const [key, id] of snapshot.ids) run.ids.set(key, id);
    for (const key of snapshot.written) run.written.add(key);
    for (const key of snapshot.complete) run.complete.add(key);
    for (const key of snapshot.finished) run.finished.add(key);
    for (const [id, flags] of snapshot.completion) run.completion.set(id, flags);
    for (const [key, meta] of snapshot.assetMetas) run.assetMetas.set(key, meta);
    for (const [key, id] of snapshot.assetIds) run.assetIds.set(key, id);
    for (const [key, id] of snapshot.pending) run.pending.set(key, id);
    for (const [key, series] of snapshot.uploaded) run.uploaded.set(key, series);
    for (const key of snapshot.announced) run.announced.add(key);
    return run;
  }
}

function isSlug(error: unknown, ...slugs: string[]): error is ApiError {
  return error instanceof ApiError && slugs.includes(error.slug);
}

/** The row ID a plan patient has or will have: the existing patient's, or one assigned once. */
export function patientIdOf(patient: PlanPatient, run: UploadRun, index: ProjectIndex): string {
  return existingPatient(index, patient.pseudonym)?.id ?? run.id(`patient:${patient.key}`);
}

/** The series metadata's record of the masks its pixels got (WP-93), when it has any. */
function pixelMasksOf(series: PlanSeries): Pick<SeriesMeta, "pixelMasks"> {
  const [first, ...rest] = (series.masks ?? []).map(({ x, y, width, height }) => ({
    x,
    y,
    width,
    height,
  }));
  return first ? { pixelMasks: [first, ...rest] } : {};
}

/** Drops members whose value is `undefined`, which `entity-meta-v1` documents may not hold. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * Runs the plan. Resolves when every patient and series is done; a series or patient that
 * fails is reported through `events` and the others go on. Rejects only on abort.
 */
export async function runUpload(
  plan: readonly PlanPatient[],
  run: UploadRun,
  deps: RunDeps,
  events: RunEvents,
  signal: AbortSignal,
): Promise<{ failed: number }> {
  const { projectId, siteId, index, host } = deps;
  const uidKey = await importUidKey(deps.uidSecret);
  const path = { params: { path: { project_id: projectId } }, signal };
  let failed = 0;

  /** Runs a write; after `stale-epoch`, re-reads the keys and runs it again (it re-seals). */
  async function write(operation: () => Promise<unknown>): Promise<void> {
    try {
      await withRetry(operation, { signal });
    } catch (error) {
      if (!isSlug(error, "stale-epoch")) throw error;
      await deps.refreshKeys();
      await withRetry(operation, { signal });
    }
  }

  /**
   * Rewrites the metadata of an existing patient or series at `revision` (the stored one + 1).
   * If the row moved on meanwhile (`stale-revision`: another writer, or a retry of a rewrite that
   * did land), seals again on top of the revision stored now: the last writer wins, as before.
   */
  async function rewriteMeta(
    kind: "patient" | "series",
    id: string,
    parentId: string | null,
    meta: PatientMeta | SeriesMeta,
    revision: number,
  ): Promise<void> {
    const patch = async (next: number) => {
      const encMeta = await sealMeta(projectId, id, defined(meta), parentId, next);
      if (kind === "patient") {
        return unwrap(
          await api.PATCH("/v1/projects/{project_id}/patients/{patient_id}", {
            params: { path: { project_id: projectId, patient_id: id } },
            body: { encMeta },
            signal,
          }),
        );
      }
      return unwrap(
        await api.PATCH("/v1/projects/{project_id}/series/{series_id}", {
          params: { path: { project_id: projectId, series_id: id } },
          body: { encMeta },
          signal,
        }),
      );
    };
    const stored = async () =>
      kind === "patient"
        ? unwrap(
            await api.GET("/v1/projects/{project_id}/patients/{patient_id}", {
              params: { path: { project_id: projectId, patient_id: id } },
              signal,
            }),
          )
        : unwrap(
            await api.GET("/v1/projects/{project_id}/series/{series_id}", {
              params: { path: { project_id: projectId, series_id: id } },
              signal,
            }),
          );
    await write(async () => {
      try {
        return await patch(revision);
      } catch (error) {
        if (!isSlug(error, "stale-revision")) throw error;
        return patch((await stored()).encMeta.revision + 1);
      }
    });
  }

  // --- Patients ---------------------------------------------------------------------------

  const patientWrites = new Map<string, Promise<{ id: string; context: number }>>();

  async function writePatient(patient: PlanPatient): Promise<{ id: string; context: number }> {
    const key = `patient:${patient.key}`;
    const existing = existingPatient(index, patient.pseudonym);
    const id = patientIdOf(patient, run, index);
    if (!run.written.has(key)) {
      events.onPatient?.(patient.key, "writing");
      const form = defined(patient.form) as PatientMeta["form"];
      if (!existing) {
        await write(async () => {
          const meta: PatientMeta = { kind: "patient", pseudonym: patient.pseudonym.trim(), form };
          return unwrap(
            await api.POST("/v1/projects/{project_id}/patients", {
              ...path,
              body: { id, siteId, encMeta: await sealMeta(projectId, id, defined(meta), null) },
            }),
          );
        });
      } else if (patient.formEdited) {
        const meta: PatientMeta = { ...existing.meta, form };
        await rewriteMeta("patient", id, null, meta, existing.revision + 1);
      }
      run.written.add(key);
    }
    events.onPatient?.(patient.key, "done");
    return { id, context: await patientDateShift(uidKey, id) };
  }

  function patientOnce(patient: PlanPatient) {
    let promise = patientWrites.get(patient.key);
    if (!promise) {
      promise = writePatient(patient);
      // A failed write is tried again by the next series that needs it.
      promise.catch(() => patientWrites.delete(patient.key));
      patientWrites.set(patient.key, promise);
    }
    return promise;
  }

  // --- Studies ----------------------------------------------------------------------------

  const studyWrites = new Map<string, Promise<string>>();

  /** Ordinals continue after the patient's existing studies, in plan order. */
  function ordinalOf(patient: PlanPatient, study: PlanStudy, patientId: string): number {
    let last = 0;
    for (const known of index.studiesOf(patientId)) last = Math.max(last, known.ordinal);
    return last + 1 + patient.studies.filter((s) => included(s).length > 0).indexOf(study);
  }

  function studyOnce(
    patient: PlanPatient,
    study: PlanStudy,
    patientId: string,
    meta: () => Promise<StudyMeta>,
  ): Promise<string> {
    const key = `study:${patient.key}/${study.key}`;
    let promise = studyWrites.get(key);
    if (!promise) {
      promise = (async () => {
        const id = run.id(key);
        if (run.written.has(key)) return id;
        const studyMeta = defined(await meta());
        await write(async () =>
          unwrap(
            await api.POST("/v1/projects/{project_id}/studies", {
              ...path,
              body: {
                id,
                patientId,
                ordinal: ordinalOf(patient, study, patientId),
                encMeta: await sealMeta(projectId, id, studyMeta, patientId),
              },
            }),
          ),
        );
        run.written.add(key);
        return id;
      })();
      promise.catch(() => studyWrites.delete(key));
      studyWrites.set(key, promise);
    }
    return promise;
  }

  // --- Series -----------------------------------------------------------------------------

  async function uploadSeries(patient: PlanPatient, study: PlanStudy, series: PlanSeries) {
    const { scanned } = series;
    const total = scanned.assets.length;
    const keyOf = (i: number) => {
      const identity = run.identities.get(`${series.key}@${i}`);
      return identity === undefined ? undefined : `${series.key}#${identity}`;
    };
    const isComplete = (i: number) => {
      const key = keyOf(i);
      return key !== undefined && run.complete.has(key);
    };
    const completeCount = () => scanned.assets.filter((_, i) => isComplete(i)).length;
    const report = (state: SeriesState, fraction?: number, error?: unknown) =>
      events.onSeries?.(series.key, {
        state,
        assets: total,
        complete: completeCount(),
        fraction: fraction ?? (total === 0 ? 1 : completeCount() / total),
        error,
      });
    if (run.finished.has(series.key)) {
      report("done");
      return;
    }
    report("preparing");
    const entry = deps.entries.get(series.modality);
    if (!entry) throw new Error(`no modality entry ${series.modality}`);
    const owner = await patientOnce(patient);
    const context: IngestContext = {
      entry,
      uidKey: deps.uidSecret,
      dateShiftDays: owner.context,
      pseudonym: patient.pseudonym.trim(),
      ...(series.masks?.length ? { masks: series.masks } : {}),
    };
    // Assets an earlier page uploaded (WP-71): DICOM instances are known by their remapped UIDs
    // without de-identifying them again; other files once prepared, by their bytes' hash.
    const prefix = `${series.key}#`;
    if (
      !run.identified.has(series.key) &&
      [...run.complete, ...run.assetIds.keys()].some((key) => key.startsWith(prefix))
    ) {
      const uids = await host.identify(series, context);
      uids.forEach((uid, i) => {
        if (uid) run.identities.set(`${series.key}@${i}`, `uid:${uid}`);
      });
      run.identified.add(series.key);
    }
    const described = await host.describe(series, context);
    const studyId = await studyOnce(patient, study, owner.id, async () => ({
      kind: "study",
      ...described.study,
      timepoint: study.timepoint,
    }));
    const seriesKey = `series:${series.key}`;
    const seriesId = run.id(seriesKey);
    if (!run.written.has(seriesKey)) {
      const meta: SeriesMeta = defined({
        ...described.meta,
        sequence: series.sequence,
        ...pixelMasksOf(series),
      });
      await write(async () =>
        unwrap(
          await api.POST("/v1/projects/{project_id}/series", {
            ...path,
            body: {
              id: seriesId,
              studyId,
              modality: series.modality,
              plugin: series.plugin,
              encMeta: await sealMeta(projectId, seriesId, meta, studyId),
              deidReceipt: { ...described.receipt },
            },
          }),
        ),
      );
      run.written.add(seriesKey);
      deps.changed?.();
    }

    report("uploading");
    const next = () => scanned.assets.findIndex((_, i) => !isComplete(i));
    let resealed = 0;
    while (next() !== -1) {
      let batch = run.batches.get(series.key);
      if (!batch) {
        const indices: number[] = [];
        const keys: string[] = [];
        const sources: UploadSource[] = [];
        let bytes = 0;
        for (let i = next(); i < total && indices.length < BATCH_ASSETS; i++) {
          if (isComplete(i)) continue;
          if (bytes >= BATCH_BYTES) break;
          const prepared = await host.prepare(series, i, context);
          signal.throwIfAborted();
          const identity = await assetIdentity(prepared.bytes, prepared.meta);
          run.identities.set(`${series.key}@${i}`, identity);
          const key = `${series.key}#${identity}`;
          // Uploaded before a reload: its bytes are not sent again.
          if (run.complete.has(key)) continue;
          bytes += prepared.bytes.byteLength;
          // Before sealing, which may hand the bytes to the crypto worker.
          const layout = await fileGeometry(prepared.bytes, prepared.meta);
          const source = await sealAssetSource(
            projectId,
            seriesId,
            new Uint8Array(prepared.bytes),
            prepared.meta,
          );
          run.assetMetas.set(key, { id: source.slot.id, meta: prepared.meta, ...layout });
          run.assetIds.set(key, source.slot.id);
          sources.push(source);
          indices.push(i);
          keys.push(key);
        }
        batch = { indices, keys, sources };
        run.batches.set(series.key, batch);
      }
      if (batch.sources.length > 0) {
        // The kept state knows the batch's IDs before the server does.
        await deps.save?.();
        const sent = new Map<string, number>();
        const sizes = new Map(batch.sources.map((source) => [source.slot.id, source.slot.size]));
        const keyById = new Map(
          batch.sources.map((source, i) => [source.slot.id, batch.keys[i] ?? ""]),
        );
        try {
          await uploadAssets(projectId, batch.sources, {
            signal,
            parts: run.parts,
            onProgress: (id, bytes) => {
              sent.set(id, bytes);
              let partial = 0;
              for (const [asset, done] of sent) {
                if (!run.complete.has(keyById.get(asset) ?? "")) {
                  partial += done / (sizes.get(asset) ?? 1);
                }
              }
              report("uploading", total === 0 ? 1 : (completeCount() + partial) / total);
            },
            onComplete: (id) => {
              const key = keyById.get(id);
              if (key) run.complete.add(key);
              deps.changed?.();
            },
          });
        } catch (error) {
          if (!isSlug(error, "stale-epoch") || ++resealed > 2) throw error;
          // Sealed under an epoch that rotated: drop the batch and seal it again, new IDs and all.
          await deps.refreshKeys();
          await Promise.all(batch.sources.map((source) => dropPending(source.slot.id)));
          for (const key of batch.keys) {
            run.assetIds.delete(key);
            run.assetMetas.delete(key);
          }
          run.batches.delete(series.key);
          continue;
        }
        for (const key of batch.keys) run.complete.add(key);
      }
      run.batches.delete(series.key);
      report("uploading");
    }
    // The series' canonical geometry, which processors read from its metadata: a DICOM
    // volume's (specs/geometry/volume-v1.md §3) once every instance's metadata is known, or the
    // header's of a series' one NIfTI or NRRD file (§4, §5).
    const geometryKey = `geometry:${series.key}`;
    if (!run.written.has(geometryKey)) {
      // Metadata a Lock dropped (`dropPlaintext`): the files are read again; their bytes are
      // stored already.
      for (let i = 0; i < total; i++) {
        const key = keyOf(i);
        const id = key === undefined ? undefined : run.assetIds.get(key);
        if (key === undefined || !id || run.assetMetas.has(key)) continue;
        const prepared = await host.prepare(series, i, context);
        signal.throwIfAborted();
        const layout = await fileGeometry(prepared.bytes, prepared.meta);
        run.assetMetas.set(key, { id, meta: prepared.meta, ...layout });
      }
    }
    const metas = scanned.assets.map((_, i) => {
      const key = keyOf(i);
      return key === undefined ? undefined : run.assetMetas.get(key);
    });
    if (!run.written.has(geometryKey)) {
      const layout = seriesLayout(metas.flatMap((m) => (m ? [m] : [])));
      if (layout.geometry || layout.volumes) {
        const meta: SeriesMeta = defined({
          ...described.meta,
          sequence: series.sequence,
          ...pixelMasksOf(series),
          ...layout,
        });
        // The series was created at revision 0 (by this run, or by its earlier attempt).
        await rewriteMeta("series", seriesId, studyId, meta, 1);
      }
      run.written.add(geometryKey);
    }
    const thumbnailKey = `thumbnail:${series.key}`;
    if (!run.written.has(thumbnailKey)) {
      await uploadThumbnail(series, seriesId);
      run.written.add(thumbnailKey);
      deps.changed?.();
    }
    run.finished.add(series.key);
    run.uploaded.set(series.key, {
      patientId: owner.id,
      studyId,
      seriesId,
      plugin: series.plugin,
    });
    deps.changed?.();
    report("done");
  }

  /**
   * The series' thumbnail (WP-94): its middle image's pixel preview with the series' masks, a
   * small PNG sealed and uploaded as an asset of role `thumbnail`. Series without previews
   * (volume files, videos, slides, meshes, signals, compressed DICOM) get none; a thumbnail that
   * fails is left out, never failing the upload.
   */
  async function uploadThumbnail(series: PlanSeries, seriesId: string): Promise<void> {
    const total = series.scanned.assets.length;
    if (!series.scanned.pixels || total === 0) return;
    try {
      const preview = await host.preview(series, Math.floor(total / 2));
      const thumbnail = thumbnailOf(preview, series.masks ?? []);
      const png = await encodePng(thumbnail);
      const source = await sealAssetSource(projectId, seriesId, png, {
        kind: "asset",
        format: "thumbnail",
        mediaType: "image/png",
        image: { width: thumbnail.width, height: thumbnail.height },
      });
      await uploadAssets(projectId, [{ ...source, slot: { ...source.slot, role: "thumbnail" } }], {
        signal,
      });
    } catch (error) {
      if (isAbort(error) || signal.aborted) throw error;
      console.warn("No thumbnail for this series", error);
    }
  }

  /** Whether the server holds asset `id` complete (and live). */
  async function storedComplete(id: string): Promise<boolean> {
    try {
      const asset = await withRetry(
        async () =>
          unwrap(
            await api.GET("/v1/projects/{project_id}/assets/{asset_id}", {
              params: { path: { project_id: projectId, asset_id: id } },
              signal,
            }),
          ),
        { signal },
      );
      return asset.state === "complete" && !asset.deletedAt;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  /** Tombstones an asset left pending by a dropped batch, if the server recorded it. */
  async function dropPending(id: string): Promise<void> {
    try {
      await withRetry(
        async () =>
          unwrap(
            await api.DELETE("/v1/projects/{project_id}/assets/{asset_id}", {
              params: { path: { project_id: projectId, asset_id: id } },
              signal,
            }),
          ),
        { signal },
      );
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }

  // Assets of batches whose sources are gone (a Lock, a reload, a crash): complete on the server,
  // they count as uploaded; otherwise they are tombstoned and go again under new IDs.
  for (const [key, id] of [...run.pending]) {
    if (await storedComplete(id)) run.complete.add(key);
    else {
      await dropPending(id);
      run.assetIds.delete(key);
      run.assetMetas.delete(key);
    }
    run.pending.delete(key);
  }

  // Every row's ID is kept before the first one is written, so a reload finds them again.
  for (const patient of plan) {
    patientIdOf(patient, run, index);
    for (const study of patient.studies) {
      if (included(study).length === 0) continue;
      run.id(`study:${patient.key}/${study.key}`);
      for (const series of included(study)) run.id(`series:${series.key}`);
    }
  }
  await deps.save?.();

  // --- Scheduling -------------------------------------------------------------------------

  /** A series' assets known to be complete. */
  const completeOf = (series: PlanSeries) =>
    series.scanned.assets.filter((_, i) => {
      const identity = run.identities.get(`${series.key}@${i}`);
      return identity !== undefined && run.complete.has(`${series.key}#${identity}`);
    }).length;

  const tasks: (() => Promise<void>)[] = [];
  for (const patient of plan) {
    if (!hasSeries(patient)) {
      tasks.push(async () => {
        try {
          await patientOnce(patient);
        } catch (error) {
          if (isAbort(error)) throw error;
          failed++;
          events.onPatient?.(patient.key, "failed", error);
        }
      });
    }
    for (const study of patient.studies) {
      for (const series of included(study)) {
        events.onSeries?.(series.key, {
          state: run.finished.has(series.key) ? "done" : "waiting",
          assets: series.scanned.assets.length,
          complete: completeOf(series),
          fraction: 0,
        });
        tasks.push(async () => {
          try {
            await uploadSeries(patient, study, series);
          } catch (error) {
            if (isAbort(error) || signal.aborted) throw error;
            failed++;
            const { assets } = series.scanned;
            const complete = completeOf(series);
            events.onSeries?.(series.key, {
              state: "failed",
              assets: assets.length,
              complete,
              fraction: assets.length === 0 ? 0 : complete / assets.length,
              error,
            });
          }
        });
      }
    }
  }
  let next = 0;
  await Promise.all(
    Array.from({ length: SERIES_AT_ONCE }, async () => {
      while (next < tasks.length) {
        const task = tasks[next++];
        await task?.();
      }
    }),
  );

  // --- Completion flags -------------------------------------------------------------------

  /** Recomputes a patient's flags once all its series are uploaded (spec §4, §11). */
  async function writeCompletion(patient: PlanPatient): Promise<void> {
    const id = patientIdOf(patient, run, index);
    const shapes: StudyShape[] = [
      ...index.studiesOf(id).map((study) => ({
        timepoint: study.meta.timepoint,
        series: index
          .seriesOf(study.id)
          .map(({ modality, meta }) => ({ modality, sequence: meta.sequence })),
      })),
      ...patient.studies
        .filter((study) => included(study).length > 0)
        .map((study) => ({ timepoint: study.timepoint, series: included(study) })),
    ];
    const current = run.completion.get(id) ?? index.patients.get(id)?.completion ?? {};
    const flags = completionFlags(deps.structure, current, shapes);
    if (!flags || JSON.stringify(flags) === JSON.stringify(current)) return;
    await withRetry(
      async () =>
        unwrap(
          await api.PATCH("/v1/projects/{project_id}/patients/{patient_id}", {
            params: { path: { project_id: projectId, patient_id: id } },
            body: { completion: flags },
            signal,
          }),
        ),
      { signal },
    );
    run.completion.set(id, flags);
  }

  for (const patient of plan) {
    const series = patient.studies.flatMap(included);
    if (series.length === 0 || !series.every(({ key }) => run.finished.has(key))) continue;
    try {
      await writeCompletion(patient);
    } catch (error) {
      if (isAbort(error) || signal.aborted) throw error;
      failed++;
      events.onPatient?.(patient.key, "failed", error);
    }
  }

  const fresh = [...run.uploaded].filter(([key]) => !run.announced.has(key));
  if (deps.onUploaded && fresh.length > 0) {
    for (const [key] of fresh) run.announced.add(key);
    await deps.onUploaded(fresh.map(([, uploaded]) => uploaded));
  }
  return { failed };
}
