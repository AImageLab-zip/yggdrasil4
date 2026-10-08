/**
 * Descriptor files the admin chose in the setup wizard's Processors step, kept on this device in
 * the encrypted draft store (specs/ygg1 §10.2) so the register dialog offers them instead of
 * asking for the same file again once the manifest is published. They keep the file's exact
 * bytes, since the registration commits to their SHA-256 and the processor checks it; each
 * stored copy is hashed again when read, and one whose hash differs is dropped.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { fromBase64, KEYED, keyWorker, toBase64 } from "../crypto/keys.ts";
import { isProblem, type ParsedDescriptor, parseDescriptor } from "./descriptor.ts";

/** A kept file, for the manifest entry it was added as (entries can be renamed later). */
export interface KeptDescriptor extends ParsedDescriptor {
  readonly entry: string;
}

interface StoredDescriptor {
  readonly entry: string;
  /** Hex SHA-256 of the bytes when they were chosen. */
  readonly sha256: string;
  /** The exact bytes, base64. */
  readonly bytes: string;
}

interface Stored {
  readonly v: 1;
  readonly descriptors: readonly StoredDescriptor[];
}

/** At most this many files are kept per project; the oldest go first. */
const MAX_KEPT = 32;

/**
 * The draft-store ID of a project's kept descriptors: a UUIDv7 derived from the project's (the
 * wizard's Basics draft and the export form flip the same byte with other masks).
 */
export function keptDescriptorsId(projectId: string): string {
  const hex = projectId.replace(/-/g, "");
  const last = (Number.parseInt(hex.slice(30), 16) ^ 0x3c).toString(16).padStart(2, "0");
  const id = `${hex.slice(0, 30)}${last}`;
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

export function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decode(text: string | null): StoredDescriptor[] {
  if (!text) return [];
  try {
    const stored = JSON.parse(text) as Partial<Stored>;
    if (stored.v !== 1 || !Array.isArray(stored.descriptors)) return [];
    return stored.descriptors.filter(
      (d): d is StoredDescriptor =>
        typeof d?.entry === "string" && typeof d.sha256 === "string" && typeof d.bytes === "string",
    );
  } catch {
    return [];
  }
}

async function load(projectId: string): Promise<StoredDescriptor[]> {
  return decode(await keyWorker().loadDraft(keptDescriptorsId(projectId)));
}

/** The kept files that still parse and hash to what was stored, newest first. */
export const keptDescriptorsQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "kept-descriptors"],
    queryFn: async (): Promise<KeptDescriptor[]> => {
      const kept: KeptDescriptor[] = [];
      for (const stored of [...(await load(projectId))].reverse()) {
        let bytes: Uint8Array<ArrayBuffer>;
        try {
          bytes = fromBase64(stored.bytes);
        } catch {
          continue;
        }
        const parsed = await parseDescriptor(bytes);
        if (isProblem(parsed) || hexOf(parsed.sha256) !== stored.sha256) continue;
        kept.push({ ...parsed, entry: stored.entry });
      }
      return kept;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Writes of each project's kept descriptors, in the order they were made. */
const writes = new Map<string, Promise<void>>();

function change(
  queryClient: QueryClient,
  projectId: string,
  edit: (descriptors: StoredDescriptor[]) => StoredDescriptor[],
): Promise<void> {
  const write = (writes.get(projectId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const next = edit(await load(projectId)).slice(-MAX_KEPT);
      const stored: Stored = { v: 1, descriptors: next };
      await keyWorker().saveDraft(keptDescriptorsId(projectId), JSON.stringify(stored));
    })
    .finally(() =>
      queryClient.invalidateQueries({ queryKey: keptDescriptorsQuery(projectId).queryKey }),
    );
  writes.set(projectId, write);
  return write;
}

/** Keeps the exact file chosen for manifest entry `entry`. */
export function keepDescriptor(
  queryClient: QueryClient,
  projectId: string,
  entry: string,
  parsed: ParsedDescriptor,
): Promise<void> {
  const sha256 = hexOf(parsed.sha256);
  return change(queryClient, projectId, (descriptors) => [
    ...descriptors.filter((d) => !(d.entry === entry && d.sha256 === sha256)),
    { entry, sha256, bytes: toBase64(parsed.bytes) },
  ]);
}

/** Forgets the file kept for `entry` with hash `sha256`: once it is registered. */
export function forgetDescriptor(
  queryClient: QueryClient,
  projectId: string,
  entry: string,
  sha256: Uint8Array,
): Promise<void> {
  const hex = hexOf(sha256);
  return change(queryClient, projectId, (descriptors) =>
    descriptors.filter((d) => !(d.entry === entry && d.sha256 === hex)),
  );
}

/**
 * The kept file to offer for a manifest entry: one kept for it whose descriptor fits it, else
 * another that fits (the entry was renamed since), else none.
 */
export function keptFor(
  kept: readonly KeptDescriptor[],
  entry: string,
  fits: (descriptor: KeptDescriptor) => boolean,
): KeptDescriptor | undefined {
  return kept.find((d) => d.entry === entry && fits(d)) ?? kept.find(fits);
}
