/**
 * Runs the chain pass (architecture §39) while the workspace is open: once the index is
 * decrypted, then every minute, for members allowed to run processors. Triggers run in clients,
 * so a derived series gets its on-upload processors from whichever member's browser comes first;
 * the server keeps each job once. The same pass starts stacked processors (contracts 1.34.0) on
 * the targets whose inputs are now there (`startReadyJobs`).
 */
import { useQueryClient } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { useEffect, useRef } from "react";
import type { ProjectIndex } from "../data/projectIndex.ts";
import type { Project } from "../projects/data.ts";
import { chainDerivedSeries, startReadyJobs } from "./trigger.ts";

const CHAIN_EVERY_MS = 60_000;

export function useChaining(
  project: Project,
  manifest: Manifest | undefined,
  index: ProjectIndex | undefined,
): void {
  const queryClient = useQueryClient();
  const latest = useRef({ manifest, index });
  latest.current = { manifest, index };
  const allowed = !!project.membership?.permissions.includes("jobs.run");
  const ready = allowed && !!index && !!manifest;
  useEffect(() => {
    if (!ready) return;
    let running = false;
    const pass = async () => {
      const { manifest: current, index: now } = latest.current;
      if (running || !now) return;
      running = true;
      try {
        await chainDerivedSeries(queryClient, project, current, now);
        // Stacked processors whose inputs are now there (contracts 1.34.0).
        await startReadyJobs(queryClient, project, current);
      } catch {
        // The next pass tries again; the Processors page shows what waits.
      } finally {
        running = false;
      }
    };
    void pass();
    const timer = setInterval(() => void pass(), CHAIN_EVERY_MS);
    return () => clearInterval(timer);
  }, [ready, queryClient, project]);
}
