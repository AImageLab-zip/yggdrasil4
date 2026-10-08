/**
 * Whose proposal a member sees (spec §10): a processor's annotation is named after the verified
 * descriptor of the registration that signed it (`OpenedAnnotation.signer`), with the version its
 * provenance states, never after the server's copy of the descriptor. Without a verified
 * descriptor the provenance names it: "Processor {entry} {version}".
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { createContext, type ReactNode, useContext } from "react";
import { defineMessage, type IntlShape, useIntl } from "react-intl";
import type { OpenedAnnotation } from "../annotate/api.ts";
import { descriptorCheckQuery, processorsQuery } from "./api.ts";

export const processorLabel = defineMessage<{ id: string; version: string }>({
  id: "review.processor",
  defaultMessage: "Processor {id} {version}",
});

const namedLabel = defineMessage<{ name: string; version: string }>({
  id: "processors.proposalName",
  defaultMessage: "{name} {version}",
});

/** Verified descriptors by registration ID. */
type Verified = ReadonlyMap<string, ProcessorDescriptor>;

const VerifiedDescriptors = createContext<Verified>(new Map());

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
  return <VerifiedDescriptors.Provider value={verified}>{children}</VerifiedDescriptors.Provider>;
}

/** The name of a processor annotation's author, from what `verified` holds. */
export function proposerName(
  intl: IntlShape,
  verified: Verified,
  { row, signer }: Pick<OpenedAnnotation, "row" | "signer">,
): string {
  const actor = row.provenance.actor;
  const descriptor = signer === undefined ? undefined : verified.get(signer);
  if (actor.kind === "processor" && descriptor) {
    return intl.formatMessage(namedLabel, { name: descriptor.name, version: actor.version });
  }
  return intl.formatMessage(processorLabel, {
    id: actor.id,
    version: actor.kind === "processor" ? actor.version : "",
  });
}

/** `proposerName` with the descriptors of the nearest `ProcessorNamesProvider`. */
export function useProposerName(): (
  annotation: Pick<OpenedAnnotation, "row" | "signer">,
) => string {
  const intl = useIntl();
  const verified = useContext(VerifiedDescriptors);
  return (annotation) => proposerName(intl, verified, annotation);
}
