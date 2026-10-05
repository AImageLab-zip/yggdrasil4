/** The project's published manifest as members read it: names and guidelines opened. */
import { useQuery } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { useMemo } from "react";
import { manifestQuery } from "../wizard/setup.ts";
import { openedManifestQuery } from "../wizard/text.ts";
import type { Project } from "./data.ts";

/** The published manifest with its names decrypted where possible; undefined until loaded. */
export function usePublishedManifest(
  project: Pick<Project, "id" | "manifestVersion"> | undefined,
): Manifest | undefined {
  const version = project?.manifestVersion ?? 0;
  const id = project?.id ?? "";
  const published = useQuery({ ...manifestQuery(id, version), enabled: version > 0 });
  const opened = useQuery({
    ...openedManifestQuery(id, version, published.data?.manifest ?? ""),
    enabled: published.data !== undefined,
  });
  const text = opened.data?.text;
  return useMemo(() => (text === undefined ? undefined : (JSON.parse(text) as Manifest)), [text]);
}
