/**
 * Whose proposal a member sees (spec §10): a processor's annotation is named after the verified
 * descriptor of the registration that signed it (`OpenedAnnotation.signer`), with the version its
 * provenance states, never after the server's copy of the descriptor. Without a verified
 * descriptor the provenance names it: "Processor {entry} {version}". A registration the verified
 * log has removed is marked as such (YGG1 §6.2, review finding R1-L2): its earlier outputs still
 * verify, but whoever kept its key could have written them.
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { createContext, type ReactNode, useContext } from "react";
import { defineMessage, type IntlShape, useIntl } from "react-intl";
import type { OpenedAnnotation } from "../annotate/api.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { descriptorCheckQuery, type Processor, processorsQuery } from "./api.ts";

export const processorLabel = defineMessage<{ id: string; version: string }>({
  id: "review.processor",
  defaultMessage: "Processor {id} {version}",
});

const namedLabel = defineMessage<{ name: string; version: string }>({
  id: "processors.proposalName",
  defaultMessage: "{name} {version}",
});

const datasetLabel = defineMessage<{ dataset: string }>({
  id: "processors.datasetName",
  defaultMessage: "Ground truth: {dataset}",
});

const removedLabel = defineMessage<{ name: string }>({
  id: "processors.removedProposer",
  defaultMessage: "{name} (removed processor)",
});

const unverifiedName = defineMessage<{ entry: string }>({
  id: "processors.unverifiedName",
  defaultMessage: "Processor {entry} (unverified)",
});

/** The verified descriptors of a project's registrations, by registration ID. */
export function useVerifiedDescriptors(
  projectId: string,
  enabled = true,
): ReadonlyMap<string, ProcessorDescriptor> {
  const processors = useQuery({ ...processorsQuery(projectId), enabled });
  const checks = useQueries({
    queries: (enabled ? (processors.data ?? []) : []).map((processor) =>
      descriptorCheckQuery(projectId, processor),
    ),
  });
  const verified = new Map<string, ProcessorDescriptor>();
  (processors.data ?? []).forEach((processor, i) => {
    const check = checks[i]?.data;
    if (check?.status === "verified") verified.set(processor.id, check.descriptor);
  });
  return verified;
}

/**
 * Names registrations in lists, badges and dialogs (threat-model limit 11, closed):
 * the verified descriptor's name, or the manifest entry the server lists with a mark while the
 * descriptor does not check, never the server's copy of the descriptor alone.
 */
export function registeredName(
  intl: IntlShape,
  verified: ReadonlyMap<string, ProcessorDescriptor>,
  processor: Processor,
): string {
  return (
    verified.get(processor.id)?.name ??
    intl.formatMessage(unverifiedName, { entry: processor.processor })
  );
}

/** `registeredName` over the project's verified descriptors; `fallback` names a missing one. */
export function useRegisteredNames(
  projectId: string,
  enabled = true,
): (processor: Processor | undefined, fallback?: string) => string {
  const intl = useIntl();
  const verified = useVerifiedDescriptors(projectId, enabled);
  return (processor, fallback = "?") =>
    processor ? registeredName(intl, verified, processor) : fallback;
}

/** Verified descriptors by registration ID. */
type Verified = ReadonlyMap<string, ProcessorDescriptor>;

const VerifiedDescriptors = createContext<Verified>(new Map());
/** Registrations the verified log removed. */
const RemovedProcessors = createContext<ReadonlySet<string>>(new Set());

/** The verified descriptors of the project's processors, for the proposals below it. */
export function ProcessorNamesProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const processors = useQuery(processorsQuery(projectId));
  const checks = useQueries({
    queries: (processors.data ?? []).map((processor) => descriptorCheckQuery(projectId, processor)),
  });
  const verified = new Map<string, ProcessorDescriptor>();
  (processors.data ?? []).forEach((processor, i) => {
    const check = checks[i]?.data;
    if (check?.status === "verified") verified.set(processor.id, check.descriptor);
  });
  // Removed according to the log this browser verified, never the server's status column.
  const keys = useQuery(projectKeysQuery(projectId));
  const log = keys.data?.log;
  const removed = new Set<string>(
    log && "processors" in log ? log.processors.filter((p) => !p.active).map((p) => p.id) : [],
  );
  return (
    <VerifiedDescriptors.Provider value={verified}>
      <RemovedProcessors.Provider value={removed}>{children}</RemovedProcessors.Provider>
    </VerifiedDescriptors.Provider>
  );
}

/** The name of a processor annotation's author, from what `verified` holds. */
export function proposerName(
  intl: IntlShape,
  verified: Verified,
  { row, signer }: Pick<OpenedAnnotation, "row" | "signer">,
  removed: ReadonlySet<string> = new Set(),
): string {
  const actor = row.provenance.actor;
  // An imported annotation is the dataset's, whoever brought it in (`ygg annotate`).
  if (row.dataset) return intl.formatMessage(datasetLabel, { dataset: row.dataset });
  const descriptor = signer === undefined ? undefined : verified.get(signer);
  const name =
    actor.kind === "processor" && descriptor
      ? intl.formatMessage(namedLabel, { name: descriptor.name, version: actor.version })
      : intl.formatMessage(processorLabel, {
          id: actor.id,
          version: actor.kind === "processor" ? actor.version : "",
        });
  return signer !== undefined && removed.has(signer)
    ? intl.formatMessage(removedLabel, { name })
    : name;
}

/** `proposerName` with the descriptors of the nearest `ProcessorNamesProvider`. */
export function useProposerName(): (
  annotation: Pick<OpenedAnnotation, "row" | "signer">,
) => string {
  const intl = useIntl();
  const verified = useContext(VerifiedDescriptors);
  const removed = useContext(RemovedProcessors);
  return (annotation) => proposerName(intl, verified, annotation, removed);
}
