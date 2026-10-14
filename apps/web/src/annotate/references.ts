/**
 * The task panel's services for relations and attachments (WP-84, `useAnnotationServices` in
 * `@yggdrasil/plugin-api`): the annotations of the open patient a relation may link, and the
 * storage of attached files as encrypted derived assets filed under their target (a series, or a
 * study or patient: architecture §22).
 */
import type { QueryClient } from "@tanstack/react-query";
import { mediaTypeOf, safeFileName } from "@yggdrasil/annotation-references";
import { uuidv7 } from "@yggdrasil/crypto";
import type { LinkableAnnotation, PluginRegistry, StoredFile } from "@yggdrasil/plugin-api";
import type { AssetMeta, Manifest, Name } from "@yggdrasil/specs";
import { isTransient } from "@yggdrasil/upload/retry";
import type { IntlShape } from "react-intl";
import { defineMessage } from "react-intl";
import { ApiError } from "../api/client.ts";
import { assetLoader } from "../data/assets.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { saveToDevice } from "../data/save.ts";
import { fetchRow } from "../data/verify.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { uploadAssets } from "../upload/client.ts";
import { type AssetParent, sealAssetSource } from "../upload/sealing.ts";
import { isProblem, type OpenedAnnotation, taskIdOf } from "./api.ts";

/** The largest file a reader attaches: it is held whole in memory while it is encrypted. */
export const MAX_ATTACHMENT_BYTES = 200 * 1000 * 1000;

const linkLabel = defineMessage<{ task: string; label: string; n: number }>({
  id: "relation.linkable.shape",
  defaultMessage: "{task}: {label} {n, number}",
});
const linkPlace = defineMessage<{ study: string; series: string }>({
  id: "relation.linkable.place",
  defaultMessage: "{study} › {series}",
});

/** A study's name as the worklist shows it. */
function studyName(index: ProjectIndex | undefined, id: string | null): string | undefined {
  const study = id ? index?.studies.get(id) : undefined;
  if (!study) return undefined;
  const { meta } = study;
  return meta.label ?? meta.timepoint ?? meta.date ?? String(study.ordinal + 1);
}

/** A series' name as the worklist shows it. */
function seriesName(index: ProjectIndex | undefined, id: string | null): string | undefined {
  const series = id ? index?.series.get(id) : undefined;
  return series ? (series.meta.description ?? series.modality) : undefined;
}

/**
 * The annotations of a patient a relation may link: the live, opened annotations the reader may
 * see, of tasks other than relations, named after their task (and a shape after its label and
 * its place among the task's shapes of that label on its target) and placed by study and series.
 */
export function linkableAnnotations(
  intl: IntlShape,
  annotations: readonly OpenedAnnotation[],
  manifest: Manifest | undefined,
  registry: PluginRegistry,
  index: ProjectIndex | undefined,
  name: (name: Name) => string,
): LinkableAnnotation[] {
  if (!manifest) return [];
  const tasks = new Map(manifest.tasks.map((task) => [task.id, task]));
  const counts = new Map<string, number>();
  const result: LinkableAnnotation[] = [];
  const live = annotations
    .filter((opened) => opened.row.deletedAt === null && opened.body !== undefined)
    .sort((a, b) => (a.row.id < b.row.id ? -1 : 1));
  for (const opened of live) {
    const { row } = opened;
    const task = tasks.get(taskIdOf(row.task));
    if (!task || task.type.startsWith("ygg.relation.")) continue;
    const type = registry.annotationType(task.type);
    let label = name(task.name);
    const shape = type?.shape;
    if (shape) {
      const config = type.config.validate(task.config ?? {});
      const labelId = shape.label(opened.body as never);
      const found = config.ok
        ? shape.labels(config.value).find((item) => item.id === labelId)
        : undefined;
      const key = `${task.id}:${row.target.id}:${labelId}`;
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      label = intl.formatMessage(linkLabel, {
        task: name(task.name),
        label: found ? name(found.name) : labelId,
        n,
      });
    }
    const study = studyName(index, row.studyId);
    const series = seriesName(index, row.seriesId);
    const description =
      study && series ? intl.formatMessage(linkPlace, { study, series }) : (study ?? series);
    result.push({ id: row.id, taskId: task.id, label, ...(description && { description }) });
  }
  return result;
}

/** Why storing or fetching a file failed, as a problem slug for the reader. */
function slugOf(error: unknown): string {
  if (error instanceof ApiError) return error.slug || `http-${error.status}`;
  if (isTransient(error)) return "offline";
  return error instanceof Error && error.message ? error.message : "error";
}

/**
 * Encrypts `file` on this device and stores it as a derived asset filed under `parent`; returns
 * what the attachment's body records. A key epoch that changed meanwhile is fetched and the file
 * sealed again under a new asset ID.
 */
export async function attachFile(
  queryClient: QueryClient,
  projectId: string,
  parent: AssetParent,
  file: File,
): Promise<StoredFile> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("too-large");
  const mediaType = mediaTypeOf(file);
  let plaintext: Uint8Array<ArrayBuffer>;
  try {
    plaintext = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    throw new Error(slugOf(error));
  }
  const asset = await storeBytes(queryClient, projectId, parent, plaintext, mediaType);
  return { asset, name: safeFileName(file.name), mediaType, size: file.size };
}

/**
 * Encrypts `plaintext` on this device and stores it as a derived asset (format `attachment`)
 * filed under `parent`; returns its ID. Attachments (WP-84) and dictation recordings (WP-92)
 * are stored so. A key epoch that changed meanwhile is fetched and the bytes sealed again under
 * a new asset ID. Errors are problem slugs for the reader.
 */
export async function storeBytes(
  queryClient: QueryClient,
  projectId: string,
  parent: AssetParent,
  plaintext: Uint8Array<ArrayBuffer>,
  mediaType: string,
): Promise<string> {
  const meta: AssetMeta = { kind: "asset", format: "attachment", mediaType };
  try {
    const attempt = async (id: string) => {
      // The worker takes the buffer it seals: keep this one for a second attempt.
      const source = await sealAssetSource(projectId, parent, plaintext.slice(), meta, id);
      await uploadAssets(projectId, [{ ...source, slot: { ...source.slot, role: "derived" } }]);
      return id;
    };
    try {
      return await attempt(uuidv7());
    } catch (error) {
      if (!isProblem(error, "stale-epoch")) throw error;
      await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
      return await attempt(uuidv7());
    }
  } catch (error) {
    throw new Error(slugOf(error));
  }
}

/**
 * Decrypts an attached file (the asset its body names, never another row the server answers
 * with: `fetchRow`) and saves it on the reader's device.
 */
export async function downloadFile(projectId: string, file: StoredFile): Promise<void> {
  try {
    const row = await fetchRow(projectId, "asset", file.asset);
    const plaintext = await assetLoader(projectId).read(row);
    await saveToDevice(plaintext, file.name, file.mediaType);
  } catch (error) {
    throw new Error(slugOf(error));
  }
}
