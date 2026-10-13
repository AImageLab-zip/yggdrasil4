/**
 * The New snapshot form's state and its device draft (WP-96): the name, notes and options
 * autosave to the encrypted draft store (specs/ygg1 §10.2) a moment after they change and come
 * back when the page opens again (CLAUDE.md's autosave invariant: no Save button).
 */
import { useEffect, useRef } from "react";
import { beforeLock, keyWorker } from "../crypto/keys.ts";

export interface SnapshotForm {
  readonly v: 1;
  readonly name: string;
  readonly notes: string;
  /** Apply the recorded consensus. */
  readonly consensus: boolean;
  /** Accepted annotations only. */
  readonly acceptedOnly: boolean;
}

export const EMPTY_SNAPSHOT_FORM: SnapshotForm = {
  v: 1,
  name: "",
  notes: "",
  consensus: true,
  acceptedOnly: false,
};

/** A stored draft, read leniently: unknown or broken fields fall back to the empty form's. */
export function decodeSnapshotForm(text: string | null): SnapshotForm | null {
  if (!text) return null;
  try {
    const stored = JSON.parse(text) as Partial<SnapshotForm>;
    if (stored.v !== 1) return null;
    return {
      v: 1,
      name: typeof stored.name === "string" ? stored.name : "",
      notes: typeof stored.notes === "string" ? stored.notes : "",
      consensus: typeof stored.consensus === "boolean" ? stored.consensus : true,
      acceptedOnly: stored.acceptedOnly === true,
    };
  } catch {
    return null;
  }
}

export async function loadSnapshotForm(projectId: string): Promise<SnapshotForm | null> {
  return decodeSnapshotForm(await keyWorker().loadDraft("snapshot-form", projectId));
}

/** Clears the draft once the snapshot it held is made. */
export async function clearSnapshotForm(projectId: string): Promise<void> {
  await keyWorker().saveDraft("snapshot-form", projectId, JSON.stringify(EMPTY_SNAPSHOT_FORM));
}

const DELAY_MS = 250;

/**
 * Keeps `form` in the device draft 250 ms after each change, and at once when the page is
 * hidden or the keys are about to lock. Nothing is written until `ready` (the stored draft was
 * read).
 */
export function useSnapshotFormAutosave(projectId: string, form: SnapshotForm, ready: boolean) {
  const latest = useRef(form);
  latest.current = form;
  useEffect(() => {
    if (!ready) return;
    const save = () =>
      keyWorker()
        .saveDraft("snapshot-form", projectId, JSON.stringify(latest.current))
        .catch(() => undefined);
    const write = () => void save();
    const timer = window.setTimeout(write, DELAY_MS);
    window.addEventListener("pagehide", write);
    const stop = beforeLock(save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", write);
      stop();
    };
  }, [projectId, form, ready]);
}
