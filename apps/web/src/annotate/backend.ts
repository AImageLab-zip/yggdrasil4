/** The task panel's `Backend`: the annotation API and the worker's device drafts. */
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import { isTransient } from "../upload/retry.ts";
import {
  createAnnotation,
  deleteAnnotation,
  fetchMine,
  type OpenedAnnotation,
  reviseAnnotation,
  setStatus,
} from "./api.ts";
import { type Backend, SaveError, type ServerAnnotation } from "./session.ts";

/** Problems meaning the server's annotation is not the one the save was made on. */
const CONFLICTS = new Set([
  "revision-conflict",
  "annotation-exists",
  "annotation-accepted",
  "id-taken",
  "invalid-transition",
]);

export function serverAnnotation({ row, body }: OpenedAnnotation): ServerAnnotation {
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    body,
    updatedAt: row.updatedAt,
  };
}

function saveError(error: unknown): SaveError {
  if (error instanceof SaveError) return error;
  if (isTransient(error)) return new SaveError("offline", String(error));
  if (error instanceof ApiError) {
    if (error.status === 404 || CONFLICTS.has(error.slug)) {
      return new SaveError("conflict", error.message);
    }
    return new SaveError(error.slug || `http-${error.status}`, error.message);
  }
  return new SaveError("error", String(error));
}

async function mapped<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    throw saveError(error);
  }
}

export function apiBackend(queryClient: QueryClient, projectId: string, userId: string): Backend {
  const worker = keyWorker();
  return {
    create: (info, id, body, status) =>
      mapped(async () =>
        serverAnnotation(
          await createAnnotation(queryClient, projectId, {
            id,
            task: info.taskRef,
            type: info.type,
            target: info.target,
            body,
            status,
          }),
        ),
      ),
    revise: (info, server, body, status) =>
      mapped(async () =>
        serverAnnotation(
          await reviseAnnotation(queryClient, projectId, {
            id: server.id,
            revision: server.revision + 1,
            task: info.taskRef,
            body,
            status,
          }),
        ),
      ),
    submit: (server) =>
      mapped(async () => {
        const row = await setStatus(
          queryClient,
          projectId,
          server.id,
          server.revision,
          "submitted",
        );
        return { ...server, status: row.status, updatedAt: row.updatedAt };
      }),
    remove: (server) => mapped(() => deleteAnnotation(projectId, server.id)),
    fetchMine: (info) =>
      mapped(async () => {
        const mine = await fetchMine(projectId, userId, info.taskId, info.target);
        return mine ? serverAnnotation(mine) : null;
      }),
    saveLocal: (id, text) => worker.saveAnnotationDraft(projectId, id, text),
    deleteLocal: (id) => worker.deleteAnnotationDraft(projectId, id),
  };
}
