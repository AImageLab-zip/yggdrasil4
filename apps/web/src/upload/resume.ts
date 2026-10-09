/**
 * An upload kept to resume after a reload or a crash (WP-71), in the encrypted draft store
 * (specs/ygg1 §10.2, one draft per project and identity on this device): the site, the plan
 * (pseudonyms, forms, assignments, and the real patient IDs, which never leave the device), the
 * imported mapping and the run's state without plaintext (`UploadRun.snapshot`: row IDs, the
 * assets complete and in flight by identity, their de-identified metadata). The user's files are
 * not kept: picking the same files again continues the upload, and only the assets missing on
 * the server are uploaded. The draft is deleted when the upload completes or is discarded.
 */
import { keyWorker } from "../crypto/keys.ts";
import type { Mapping } from "./mapping.ts";
import type { PlanPatient } from "./plan.ts";
import { type RunSnapshot, UploadRun } from "./run.ts";

export interface KeptUpload {
  readonly siteId: string | undefined;
  readonly patients: readonly PlanPatient[];
  readonly mapping: Mapping;
  readonly run: UploadRun;
}

interface Stored {
  readonly v: 1;
  readonly siteId?: string;
  readonly patients: readonly PlanPatient[];
  readonly mapping: readonly (readonly [string, string])[];
  readonly run: RunSnapshot;
}

/**
 * The draft-store ID of a project's kept upload: a UUIDv7 derived from the project's (the other
 * per-project drafts flip the same byte with other masks).
 */
export function keptUploadId(projectId: string): string {
  const hex = projectId.replace(/-/g, "");
  const last = (Number.parseInt(hex.slice(30), 16) ^ 0x71).toString(16).padStart(2, "0");
  const id = `${hex.slice(0, 30)}${last}`;
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/** The kept upload as draft text. */
export function encodeKept(upload: KeptUpload): string {
  const stored: Stored = {
    v: 1,
    ...(upload.siteId ? { siteId: upload.siteId } : {}),
    patients: upload.patients,
    mapping: [...upload.mapping],
    run: upload.run.snapshot(),
  };
  return JSON.stringify(stored);
}

/** A kept upload from its draft text; undefined when there is none or it does not read. */
export function decodeKept(text: string | null): KeptUpload | undefined {
  if (!text) return undefined;
  try {
    const stored = JSON.parse(text) as Partial<Stored>;
    if (
      stored.v !== 1 ||
      !Array.isArray(stored.patients) ||
      !Array.isArray(stored.mapping) ||
      stored.run?.v !== 1
    ) {
      return undefined;
    }
    return {
      siteId: typeof stored.siteId === "string" ? stored.siteId : undefined,
      patients: stored.patients,
      mapping: new Map(stored.mapping),
      run: UploadRun.restore(stored.run),
    };
  } catch {
    return undefined;
  }
}

export async function loadKeptUpload(projectId: string): Promise<KeptUpload | undefined> {
  return decodeKept(await keyWorker().loadDraft(keptUploadId(projectId)));
}

export async function forgetKeptUpload(projectId: string): Promise<void> {
  await keyWorker().deleteDraft(keptUploadId(projectId));
}

/**
 * Saves `current()` to the draft store, one write at a time: a save asked for while one runs
 * starts once it ends, with the state as it is then, and saves asked for meanwhile share it.
 * `stop` drops the saves not started (the upload is over and its draft deleted).
 */
export function keptUploadSaver(
  projectId: string,
  current: () => KeptUpload,
  write: (id: string, text: string) => Promise<void> = (id, text) =>
    keyWorker().saveDraft(id, text),
): { save(): Promise<void>; stop(): Promise<void> } {
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let stopped = false;
  const once = async () => {
    if (stopped) return;
    await write(keptUploadId(projectId), encodeKept(current()));
  };
  const save = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (!running) {
      running = once().finally(() => {
        running = undefined;
      });
      return running;
    }
    if (!queued) {
      queued = running
        .catch(() => {})
        .then(() => {
          queued = undefined;
          return save();
        });
    }
    return queued;
  };
  return {
    save,
    async stop() {
      stopped = true;
      await Promise.allSettled([running, queued]);
    },
  };
}
