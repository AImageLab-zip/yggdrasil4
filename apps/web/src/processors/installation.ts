/**
 * Processors this installation runs (owner decision of 4 November 2026, docs/architecture.md §12):
 * a catalog entry that names the public keys of the processor the installation runs for it is
 * registered by the admin's browser as soon as a manifest that adds it is published, so the admin
 * presses nothing more and nobody copies a token. The processor collects its registration itself
 * with a signed claim (`POST /v1/processors/claims`, specs/ygg1 §6.6).
 *
 * The signature is the admin's, as in the register dialog, made by publishing: only per-job
 * processors are registered this way. One with full-project access receives the project key, which
 * needs the admin's explicit confirmation, so it waits for the register dialog.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { Manifest, ManifestProcessor } from "@yggdrasil/specs";
import { processorsQuery, register } from "./api.ts";
import { type OfferedProcessor, offeredProcessorsQuery, sameBytes } from "./catalog.ts";
import { entryIdOf, entryProblems, type ParsedDescriptor, type PublicKeys } from "./descriptor.ts";
import { forgetDescriptor, keptDescriptorsQuery, keptFor } from "./keptDescriptors.ts";

/** A catalog entry run by this installation: its descriptor and the keys it is run with. */
export interface InstallationProcessor {
  readonly descriptor: ParsedDescriptor;
  readonly keys: PublicKeys;
}

/**
 * The catalog entries that fit manifest entry `entry` (its outputs, inputs, trigger and access).
 * When several do, those whose descriptor gives the entry its ID, as the wizard names an entry
 * it adds (`entryIdOf`: the descriptor ID's last part, then `-2`, `-3`…): two interactive volume
 * segmenters both fit an entry `nninteractive-segmentation`, but only nnInteractive is named so.
 */
export function offersFor(
  entry: ManifestProcessor,
  manifest: Manifest,
  offered: readonly OfferedProcessor[],
): OfferedProcessor[] {
  const tasks = manifest.tasks ?? [];
  const modalities = manifest.modalities.map((m) => ({ id: m.id, plugin: m.plugin }));
  const fit = offered.filter(
    (o) => entryProblems(o.parsed.descriptor, entry, tasks, modalities).length === 0,
  );
  const named = fit.filter((o) => namesEntry(o.parsed, entry.id));
  return named.length > 0 ? named : fit;
}

function namesEntry(parsed: ParsedDescriptor, id: string): boolean {
  const base = entryIdOf(parsed.descriptor, []);
  if (id === base) return true;
  const suffix = id.startsWith(`${base}-`) ? id.slice(base.length + 1) : "";
  return /^[0-9]+$/.test(suffix);
}

/**
 * The installation's processor to register for `entry`. When this device kept the file the admin
 * chose for it (`kept`), only the catalog entry offering those exact bytes with keys: never
 * another entry of the same processor. Without one (chosen on another device), the one offered
 * entry with keys that fits it, and none when several do.
 */
export function installationProcessorFor(
  entry: ManifestProcessor,
  manifest: Manifest,
  offered: readonly OfferedProcessor[],
  kept?: ParsedDescriptor,
): InstallationProcessor | undefined {
  const run = offersFor(entry, manifest, offered).filter(
    (o) => o.publicKeys !== null && o.parsed.descriptor.access === "per-job",
  );
  const chosen = kept ? run.filter((o) => sameBytes(o.parsed.sha256, kept.sha256)) : run;
  const only = chosen.length === 1 ? chosen[0] : undefined;
  return only?.publicKeys ? { descriptor: only.parsed, keys: only.publicKeys } : undefined;
}

/**
 * Registers, for each processor entry of the just-published `manifest` without an active
 * registration, the processor this installation runs for it. Returns the entries it could not
 * register (they wait for the register dialog); never throws, since the manifest is published.
 */
export async function registerInstallationProcessors(
  queryClient: QueryClient,
  projectId: string,
  manifest: Manifest,
): Promise<string[]> {
  const entries = manifest.processors ?? [];
  if (entries.length === 0) return [];
  const failed: string[] = [];
  try {
    const [processors, offered, kept] = await Promise.all([
      queryClient.fetchQuery({ ...processorsQuery(projectId), staleTime: 0 }),
      queryClient.fetchQuery(offeredProcessorsQuery),
      queryClient.fetchQuery(keptDescriptorsQuery(projectId)).catch(() => []),
    ]);
    if (!offered.some((o) => o.publicKeys !== null)) return [];
    const registered = new Set(
      processors.filter((p) => p.status === "active").map((p) => p.processor),
    );
    const tasks = manifest.tasks ?? [];
    const modalities = manifest.modalities.map((m) => ({ id: m.id, plugin: m.plugin }));
    for (const entry of entries) {
      if (registered.has(entry.id)) continue;
      const file = keptFor(kept, entry.id, () => true);
      const found = installationProcessorFor(entry, manifest, offered, file);
      if (!found) continue;
      try {
        await register(queryClient, projectId, {
          entry,
          tasks,
          modalities,
          descriptor: found.descriptor,
          keys: found.keys,
          confirmedFullProject: false,
        });
        await forgetDescriptor(queryClient, projectId, entry.id, found.descriptor.sha256).catch(
          () => undefined,
        );
      } catch {
        failed.push(entry.id);
      }
    }
  } catch {
    return entries.map((entry) => entry.id);
  }
  return failed;
}
