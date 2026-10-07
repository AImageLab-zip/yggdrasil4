/** The task panel's `Backend`: the annotation API and the worker's device drafts. */
import type { QueryClient } from "@tanstack/react-query";
import type { AnnotationPayload } from "@yggdrasil/specs";
import { ApiError } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import { registry } from "../plugins.ts";
import { isTransient } from "../upload/retry.ts";
import {
  createAnnotation,
  deleteAnnotation,
  fetchAnnotation,
  fetchMine,
  type OpenedAnnotation,
  reviseAnnotation,
  setStatus,
} from "./api.ts";
import { type Backend, SaveError, type ServerAnnotation, type SlotInfo } from "./session.ts";

/** Problems meaning the server's annotation is not the one the save was made on. */
const CONFLICTS = new Set([
  "revision-conflict",
  "annotation-exists",
  "annotation-accepted",
  "id-taken",
  "invalid-transition",
]);

/**
 * An annotation as the session holds it: its body, or for a shape (`shape`) its whole payload,
 * the value of a shape's slot.
 */
export function serverAnnotation(
  { row, body, payload }: OpenedAnnotation,
  shape = false,
): ServerAnnotation {
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    body: shape ? payload : body,
    updatedAt: row.updatedAt,
  };
}

/** The payload a slot's value stands for. */
const payloadOf = (info: SlotInfo, value: object): AnnotationPayload =>
  info.shape === undefined
    ? {
        body: value as AnnotationPayload["body"],
        ...(info.selector && { selector: info.selector }),
      }
    : (value as AnnotationPayload);

/** The derived assets a payload's body references, as its type names them. */
function assetsOf(info: SlotInfo, payload: AnnotationPayload): readonly string[] {
  const type = registry.annotationType(info.type);
  return type?.assets?.(payload.body as never) ?? [];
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
    create: (info, id, value, status, derivedFrom, options) =>
      mapped(async () => {
        const payload = payloadOf(info, value);
        return serverAnnotation(
          await createAnnotation(queryClient, projectId, {
            id,
            task: info.taskRef,
            type: info.type,
            target: info.target,
            payload,
            status,
            assets: assetsOf(info, payload),
            derivedFrom,
            keepalive: options?.keepalive,
          }),
          info.shape !== undefined,
        );
      }),
    revise: (info, server, value, status, derivedFrom, options) =>
      mapped(async () => {
        const payload = payloadOf(info, value);
        return serverAnnotation(
          await reviseAnnotation(queryClient, projectId, {
            id: server.id,
            revision: server.revision + 1,
            task: info.taskRef,
            target: info.target,
            payload,
            status,
            assets: assetsOf(info, payload),
            derivedFrom,
            keepalive: options?.keepalive,
          }),
          info.shape !== undefined,
        );
      }),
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
    fetchMine: (info, id) =>
      mapped(async () => {
        if (info.shape !== undefined) {
          const shape = await fetchAnnotation(projectId, id);
          const actor = shape?.row.provenance.actor;
          return shape && actor?.kind === "user" && actor.id === userId
            ? serverAnnotation(shape, true)
            : null;
        }
        const mine = await fetchMine(projectId, userId, info.taskId, info.target);
        return mine ? serverAnnotation(mine) : null;
      }),
    saveLocal: (id, text) => worker.saveAnnotationDraft(projectId, id, text),
    deleteLocal: (id) => worker.deleteAnnotationDraft(projectId, id),
  };
}
