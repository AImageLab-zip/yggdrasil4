/**
 * The installation's processor catalog (spec §10): descriptors the installation offers to
 * its projects. An entry is a server-side offer, not a signed claim: picking one copies its
 * descriptor bytes into a manifest entry exactly as a descriptor file would, and the processor
 * joins the project only through the usual registration, signed here with its operator's keys
 * over the SHA-256 of those bytes (docs/architecture.md §12). An entry may name the public keys
 * of the processor the installation runs for it: publishing a manifest that adds it registers
 * that processor (`installation.ts`).
 */
import { queryOptions } from "@tanstack/react-query";
import { api, type Schemas, unwrap } from "../api/client.ts";
import {
  isProblem,
  type ParsedDescriptor,
  type PublicKeys,
  parseDescriptor,
  parsePublicKeys,
} from "./descriptor.ts";

export type CatalogEntry = Schemas["CatalogEntryOut"];

/** An entry on offer whose bytes parse to a valid descriptor, hashed here. */
export interface OfferedProcessor {
  readonly id: string;
  readonly parsed: ParsedDescriptor;
  readonly image: string | null;
  readonly note: string | null;
  /** The keys of the processor this installation runs for the entry, when it names them. */
  readonly publicKeys: PublicKeys | null;
}

export function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * The entries this installation offers. Each one's bytes are parsed and hashed here; an entry
 * whose bytes do not hold a valid descriptor is left out, whatever the server's copy says.
 */
export const offeredProcessorsQuery = queryOptions({
  queryKey: ["processor-catalog"],
  queryFn: async (): Promise<OfferedProcessor[]> => {
    const entries = unwrap(await api.GET("/v1/processor-catalog"));
    const offered: OfferedProcessor[] = [];
    for (const entry of entries) {
      const parsed = await parseDescriptor(bytesOf(entry.descriptorBytes));
      if (isProblem(parsed)) continue;
      const keys = entry.publicKeys ? parsePublicKeys(JSON.stringify(entry.publicKeys)) : null;
      offered.push({
        id: entry.id,
        parsed,
        image: entry.image,
        note: entry.note,
        publicKeys: keys && !isProblem(keys) ? keys : null,
      });
    }
    return offered;
  },
  staleTime: 60_000,
});

/** Whether two byte strings are equal (descriptor hashes). */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
