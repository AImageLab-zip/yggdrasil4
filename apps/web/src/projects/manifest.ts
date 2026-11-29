/** The project's published manifest as members read it: names and guidelines opened. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { useMemo } from "react";
import { openedManifestQuery } from "../wizard/text.ts";
import type { Project } from "./data.ts";
import { manifestQuery, pipelineQuery, withPipeline } from "./published.ts";

/**
 * The published manifest with its names decrypted where possible, its processors those of the
 * project's pipeline once it has one; undefined until loaded.
 */
export function usePublishedManifest(
  project: Pick<Project, "id" | "manifestVersion" | "pipelineVersion"> | undefined,
): Manifest | undefined {
  const version = project?.manifestVersion ?? 0;
  const pipelineVersion = project?.pipelineVersion ?? 0;
  const id = project?.id ?? "";
  const published = useQuery({ ...manifestQuery(id, version), enabled: version > 0 });
  // Once the project has a pipeline (YGG1 1.14), its steps stand for the manifest's processors.
  const pipeline = useQuery({
    ...pipelineQuery(id, pipelineVersion),
    enabled: pipelineVersion > 0,
    // A newer version keeps the last one on screen while it loads.
    placeholderData: keepPreviousData,
  });
  const opened = useQuery({
    ...openedManifestQuery(id, version, published.data?.manifest ?? ""),
    enabled: published.data !== undefined,
  });
  const text = opened.data?.text;
  const steps = pipeline.data;
  return useMemo(() => {
    if (text === undefined) return undefined;
    const manifest = JSON.parse(text) as Manifest;
    // The first version loading: the manifest's own entries, which it takes over, until then.
    if (pipelineVersion > 0 && steps === undefined) {
      return (manifest.processors ?? []).length > 0 ? manifest : undefined;
    }
    return withPipeline(manifest, steps);
  }, [text, steps, pipelineVersion]);
}
