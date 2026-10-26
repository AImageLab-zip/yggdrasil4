/**
 * Encrypting what an upload writes, in the crypto worker (architecture §4.2, §4.7): `enc_meta`
 * documents (`entity-meta-v1`) and asset containers. An asset's container is never held whole:
 * the worker hashes it once for the slot, then the upload client asks for ranges, which the
 * worker seals again under the header it made and kept, only from the plaintext it sealed.
 */
import { CHUNK_SIZE, parseAssetHeader, uuidv7 } from "@yggdrasil/crypto";
import { transfer } from "@yggdrasil/plugin-api/rpc";
import { type AssetMeta, type EntityMeta, validate } from "@yggdrasil/specs";
import { containerReader } from "@yggdrasil/upload/container";
import { ApiError, type Schemas } from "../api/client.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import type { UploadSource } from "./client.ts";

export { type ChunkSealer, containerReader } from "@yggdrasil/upload/container";

const ENTITY_META = "urn:ygg:schema:data:entity-meta:1";

/** Thrown when two sealing steps of one object landed in different epochs (a rotation). */
function staleEpoch(): ApiError {
  return new ApiError(new Response(null, { status: 409 }), {
    type: "urn:ygg:problem:stale-epoch",
    title: "The project's key epoch changed during the upload.",
  });
}

/**
 * Validates `meta` against `entity-meta-v1` and seals it as the `enc_meta` of row `id` (YGG1 1.1):
 * bound to the row's kind, its parent (`parentId`: the patient of a study, the study of a series,
 * the series of an asset; null for a patient) and `revision` (0 for a new row, the stored one
 * + 1 for a rewrite).
 */
export async function sealMeta(
  projectId: string,
  id: string,
  meta: EntityMeta,
  parentId: string | null,
  revision = 0,
): Promise<Schemas["EncMeta"]> {
  const checked = validate(ENTITY_META, meta);
  if (!checked.ok) throw new Error(`invalid entity-meta: ${JSON.stringify(checked.errors)}`);
  const { epoch, sealed } = await keyWorker().sealSmall(
    projectId,
    { context: { type: "entity-meta", kind: meta.kind, parentId }, objectId: id, revision },
    new TextEncoder().encode(JSON.stringify(meta)),
  );
  return { enc: toBase64(sealed), epoch, keyMode: "derived", revision };
}

/**
 * Where an asset is filed: a series, or (an attachment) a study or a patient. Its
 * `enc_meta` is bound to that row. An example image of a label guideline (`example`) and the
 * project's banner image (`banner`) are the project's: filed under no row, their `enc_meta` is
 * bound to the project's ID.
 */
export type AssetParent =
  | { readonly seriesId: string }
  | { readonly studyId: string }
  | { readonly patientId: string }
  | { readonly project: "example" | "banner" };

const parentIdOf = (projectId: string, parent: AssetParent): string =>
  "seriesId" in parent
    ? parent.seriesId
    : "studyId" in parent
      ? parent.studyId
      : "patientId" in parent
        ? parent.patientId
        : projectId;

/**
 * Seals a new asset of series `seriesId` (`id`: a fresh UUIDv7 unless given) under the current
 * epoch, for `uploadAssets`; an attachment passes its study or patient (`AssetParent`) instead.
 * `plaintext` is moved to the worker and back; the source keeps it to produce the container's
 * ranges until the upload is done.
 */
export async function sealAssetSource(
  projectId: string,
  parent: string | AssetParent,
  plaintext: Uint8Array<ArrayBuffer>,
  meta: AssetMeta,
  id: string = uuidv7(),
): Promise<UploadSource> {
  const filed = typeof parent === "string" ? { seriesId: parent } : parent;
  const worker = keyWorker();
  const sealed = await worker.sealAsset(projectId, id, transfer(plaintext, [plaintext.buffer]));
  const encMeta = await sealMeta(projectId, id, meta, parentIdOf(projectId, filed));
  if (encMeta.epoch !== sealed.epoch) throw staleEpoch();
  const header = await parseAssetHeader(sealed.header);
  return {
    slot: {
      id,
      ...("project" in filed ? { role: filed.project } : filed),
      size: sealed.size,
      sha256: toBase64(sealed.sha256),
      chunkSize: CHUNK_SIZE,
      encMeta,
    },
    // The worker seals ranges under the header it made, from this plaintext only (G2-L1).
    read: containerReader(header, sealed.plaintext, (first, chunks) =>
      worker.encryptChunks(projectId, sealed.seal, first, chunks),
    ),
    release: () => void worker.releaseAsset(sealed.seal),
  };
}
