/**
 * A visitor's annotation in a demo project (spec §9): the workspace's session, masks, sessions
 * and background sync run as for members, on stores that live in this tab's memory only. Nothing
 * is sealed, signed, kept on the device or sent to the server (which would refuse it), and all of
 * it is gone when the tab is closed or reloaded: the one place where work does not autosave, by
 * design, since a visitor is no member of the project.
 */
import { readLabelmapInWorker } from "@yggdrasil/cornerstone/labelmap";
import type { LabelmapIo } from "./labelmaps.ts";
import type { RecorderIo } from "./recorder.ts";
import type { Backend, ServerAnnotation } from "./session.ts";
import type { SyncIo } from "./sync.ts";

/** The session's backend: annotations by ID, in memory. */
export function memoryBackend(): Backend {
  const stored = new Map<string, ServerAnnotation>();
  const keep = (annotation: ServerAnnotation) => {
    stored.set(annotation.id, annotation);
    return Promise.resolve(annotation);
  };
  return {
    create: (_info, id, body, status, derivedFrom) =>
      keep({
        id,
        revision: 1,
        status,
        body,
        updatedAt: new Date().toISOString(),
        ...(derivedFrom && derivedFrom.length > 0 && { derivedFrom }),
      }),
    revise: (_info, server, body, status, derivedFrom) =>
      keep({
        ...server,
        revision: server.revision + 1,
        status,
        body,
        updatedAt: new Date().toISOString(),
        ...(derivedFrom && derivedFrom.length > 0 && { derivedFrom }),
      }),
    submit: (server) => keep({ ...server, status: "submitted" }),
    remove: async (server) => {
      stored.delete(server.id);
    },
    fetchMine: async (_info, id) => stored.get(id) ?? null,
    saveLocal: async () => {},
    deleteLocal: async () => {},
  };
}

/** Masks in memory: what `write` took, `read` gives back; no device drafts. */
export function memoryLabelmapIo(): LabelmapIo {
  const masks = new Map<string, Uint8Array>();
  return {
    parse: readLabelmapInWorker,
    async read(assetId) {
      const found = masks.get(assetId);
      if (!found) throw new Error("no such mask in this tab");
      return found.slice();
    },
    async write(_seriesId, assetId, plaintext) {
      masks.set(assetId, plaintext.slice());
      return assetId;
    },
    saveDraft: async () => {},
    loadDrafts: async () => [],
    deleteDraft: async () => {},
  };
}

/** No annotation sessions on the server: a visitor's span of annotation mode is its own. */
export function memoryRecorderIo(): RecorderIo {
  return {
    start: async () => {},
    heartbeat: async () => true,
    end: async () => {},
    now: () => Date.now(),
  };
}

/** Nothing on the device to sync. */
export function memorySyncIo(backend: Backend): SyncIo {
  return {
    loadAnswers: async () => [],
    loadMasks: async () => [],
    deleteAnswer: async () => {},
    deleteMask: async () => {},
    fetchMine: (info, id) => backend.fetchMine(info, id),
  };
}
