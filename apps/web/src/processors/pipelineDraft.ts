/**
 * Editing a project's pipeline (specs/pipeline/v1, YGG1 1.14; owner decision of 29 November 2026)
 * from the processors page: the steps as a draft, processors added from the installation's
 * catalog, label mappings between a processor and its tasks, and applying the draft, which signs
 * a new pipeline version in the admin's browser, registers the added processors with the keys the
 * installation runs them with and removes the processors whose step went.
 *
 * Project admins pick only what the installation offers: connecting another processor (pairing,
 * descriptor files, tokens) is a superadmin's, in the console.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  Manifest,
  PipelineInput,
  PipelineOutput,
  PipelineStep,
  ProcessorDescriptor,
} from "@yggdrasil/specs";
import { api, unwrap } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery, projectQuery } from "../projects/data.ts";
import { onLatestLog, signed } from "../projects/members.ts";
import { type Processor, processorsQuery, register, removeProcessor } from "./api.ts";
import type { OfferedProcessor } from "./catalog.ts";
import {
  bindable,
  entryIdOf,
  entryProblems,
  isSeriesOutput,
  newEntry,
  type TaskRef,
} from "./descriptor.ts";

/** The steps a manifest holds as processors' readers see it (`withPipeline`). */
export function stepsOf(manifest: Partial<Manifest> | undefined): PipelineStep[] {
  return (manifest?.processors ?? []) as PipelineStep[];
}

/** A task's labels as the editor lists them: ID and display name. */
export interface LabelRef {
  readonly id: string;
  readonly name: string;
}

/** The labels of a manifest task, names opened where the app could open them. */
export function taskLabels(manifest: Partial<Manifest> | undefined, taskId: string): LabelRef[] {
  const task = manifest?.tasks?.find((t) => t.id === taskId);
  const labels = (task?.config as { labels?: { id?: unknown; name?: unknown }[] } | undefined)
    ?.labels;
  return (labels ?? []).flatMap((label) =>
    typeof label.id === "string"
      ? [{ id: label.id, name: typeof label.name === "string" ? label.name : label.id }]
      : [],
  );
}

/** The labels an output writes, named by the descriptor where it names them (1.63.0). */
export function outputLabels(descriptor: ProcessorDescriptor, outputId: string): LabelRef[] {
  const output = descriptor.outputs.find((o) => o.id === outputId);
  if (!output || isSeriesOutput(output)) return [];
  const names = (output as { labelNames?: Record<string, string> }).labelNames ?? {};
  return (output.labels ?? []).map((id) => ({ id, name: names[id] ?? id }));
}

/** The labels an input reads, when the descriptor lists them (1.63.0). */
export function inputLabels(descriptor: ProcessorDescriptor, inputId: string): LabelRef[] {
  const input = (descriptor.inputs.annotations ?? []).find((a) => a.id === inputId) as
    | { labels?: string[]; labelNames?: Record<string, string> }
    | undefined;
  const names = input?.labelNames ?? {};
  return (input?.labels ?? []).map((id) => ({ id, name: names[id] ?? id }));
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;

/**
 * A first mapping of `from` onto `to`: a label with the same ID passes as it is, one with the
 * same name (whatever the case) maps to it, and the others map to nothing (left out), which the
 * editor shows for the admin to choose. Null when every label passes as it is.
 */
export function guessMapping(
  from: readonly LabelRef[],
  to: readonly LabelRef[],
): Record<string, string | null> | null {
  const ids = new Set(to.map((label) => label.id));
  const mapping: Record<string, string | null> = {};
  let needed = false;
  for (const label of from) {
    if (ids.has(label.id)) continue;
    needed = true;
    mapping[label.id] =
      to.find((t) => same(t.name, label.name) || same(t.id, label.name))?.id ?? null;
  }
  return needed ? mapping : null;
}

/** The modality plugins a manifest's data has. */
export function manifestPlugins(manifest: Partial<Manifest> | undefined): Set<string> {
  return new Set((manifest?.modalities ?? []).map((m) => m.plugin));
}

/** A catalog entry the editor can add, with the step it would add and why it cannot yet. */
export interface Offer {
  readonly offer: OfferedProcessor;
  readonly step: PipelineStep;
  /** Outputs that no task of the manifest can take: add such a task in setup first. */
  readonly needsTask: readonly string[];
}

/**
 * The catalog entries a project admin can add (per-job processors the installation runs, so
 * the browser registers them with their keys), reading data the project has: each with the step
 * it would add (`newEntry`, its outputs' labels mapped onto the bound tasks' by `guessMapping`).
 */
export function offers(
  offered: readonly OfferedProcessor[],
  manifest: Partial<Manifest> | undefined,
  steps: readonly PipelineStep[],
): Offer[] {
  const plugins = manifestPlugins(manifest);
  const tasks: TaskRef[] = manifest?.tasks ?? [];
  return offered.flatMap((offer) => {
    const descriptor = offer.parsed.descriptor;
    if (offer.publicKeys === null || descriptor.access !== "per-job") return [];
    if (!descriptor.inputs.modalities.some((plugin) => plugins.has(plugin))) return [];
    const id = entryIdOf(
      descriptor,
      steps.map((s) => s.id),
    );
    const entry = newEntry(descriptor, id, tasks);
    const outputs: PipelineOutput[] = [];
    const needsTask: string[] = [];
    for (const output of descriptor.outputs) {
      if (isSeriesOutput(output)) {
        const modality = manifest?.modalities?.find((m) => m.plugin === output.modality);
        if (modality) outputs.push({ output: output.id, modality: modality.id });
        else needsTask.push(output.id);
        continue;
      }
      const bound =
        entry.outputs?.find((b) => b.output === output.id)?.task ??
        tasks.find((task) => task.type === output.type)?.id;
      if (bound === undefined) {
        needsTask.push(output.id);
        continue;
      }
      const mapping = guessMapping(
        outputLabels(descriptor, output.id),
        taskLabels(manifest, bound),
      );
      outputs.push({ output: output.id, task: bound, ...(mapping && { labels: mapping }) });
    }
    const [first, ...rest] = outputs;
    const step: PipelineStep = {
      id,
      name: descriptor.name,
      catalogEntry: offer.id,
      trigger: entry.trigger,
      access: entry.access,
      ...(entry.inputs && { inputs: entry.inputs as [PipelineInput, ...PipelineInput[]] }),
      ...(first && { outputs: [first, ...rest] }),
    };
    return [{ offer, step, needsTask }];
  });
}

/** Tasks an output of `descriptor` can write into: those of its type (labels can be mapped). */
export function writableTasks(
  descriptor: ProcessorDescriptor,
  outputId: string,
  manifest: Partial<Manifest> | undefined,
): TaskRef[] {
  const output = descriptor.outputs.find((o) => o.id === outputId);
  if (!output || isSeriesOutput(output)) return [];
  return (manifest?.tasks ?? []).filter((task) => task.type === output.type);
}

/** Whether `bindable` would take the task without any mapping (every label present). */
export const fitsAsIs = bindable;

/** Why the server would refuse `step` for `descriptor` against `manifest`, as codes. */
export function stepProblems(
  step: PipelineStep,
  descriptor: ProcessorDescriptor,
  manifest: Partial<Manifest> | undefined,
): string[] {
  return entryProblems(
    descriptor,
    step,
    manifest?.tasks ?? [],
    (manifest?.modalities ?? []).map((m) => ({ id: m.id, plugin: m.plugin })),
  ).map((problem) => problem.code);
}

/** The exact text of a pipeline version: what the signed record hashes. */
export function pipelineText(version: number, steps: readonly PipelineStep[]): string {
  return `${JSON.stringify({ pipelineVersion: version, steps }, null, 2)}\n`;
}

async function sha256(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Publishes the next pipeline version, signed on the verified head. */
export async function publishPipeline(
  queryClient: QueryClient,
  projectId: string,
  steps: readonly PipelineStep[],
): Promise<number> {
  const version = await onLatestLog(queryClient, projectId, async () => {
    const { log } = await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
    const next = (log && log.alert === null ? log.pipelineVersion : 0) + 1;
    const text = pipelineText(next, steps);
    const record = await keyWorker().signLogRecord(projectId, {
      type: "pipeline",
      version: next,
      sha256: await sha256(text),
    });
    unwrap(
      await api.POST("/v1/projects/{project_id}/pipelines", {
        params: { path: { project_id: projectId } },
        body: { pipeline: text, record: signed(record) },
      }),
    );
    return next;
  });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: projectQuery(projectId).queryKey }),
    queryClient.invalidateQueries({ queryKey: projectKeysQuery(projectId).queryKey }),
  ]);
  return version;
}

/** What applying a draft did not manage, for the editor to say. */
export interface ApplyReport {
  /** Steps whose processor could not be registered: they stay in the pipeline, unconnected. */
  readonly unregistered: readonly string[];
}

/**
 * Applies a draft: removes the processors whose step the draft drops (their signed removal, as
 * the server requires before the step goes), publishes the draft as the next pipeline version,
 * then registers the processor of each step added from the catalog.
 */
export async function applyPipeline(
  queryClient: QueryClient,
  projectId: string,
  manifest: Partial<Manifest> | undefined,
  steps: readonly PipelineStep[],
  offered: readonly OfferedProcessor[],
): Promise<ApplyReport> {
  const processors: Processor[] = await queryClient.fetchQuery({
    ...processorsQuery(projectId),
    staleTime: 0,
  });
  const kept = new Set(steps.map((s) => s.id));
  for (const processor of processors) {
    if (processor.status === "active" && !kept.has(processor.processor)) {
      await removeProcessor(queryClient, projectId, processor.id);
    }
  }
  await publishPipeline(queryClient, projectId, steps);
  const registered = new Set(
    processors
      .filter((p) => p.status === "active" && kept.has(p.processor))
      .map((p) => p.processor),
  );
  const unregistered: string[] = [];
  const tasks = manifest?.tasks ?? [];
  const modalities = (manifest?.modalities ?? []).map((m) => ({ id: m.id, plugin: m.plugin }));
  for (const step of steps) {
    if (registered.has(step.id) || step.catalogEntry === undefined) continue;
    const offer = offered.find((o) => o.id === step.catalogEntry);
    if (!offer?.publicKeys) {
      unregistered.push(step.id);
      continue;
    }
    try {
      await register(queryClient, projectId, {
        entry: step,
        tasks,
        modalities,
        descriptor: offer.parsed,
        keys: offer.publicKeys,
        confirmedFullProject: false,
      });
    } catch {
      unregistered.push(step.id);
    }
  }
  return { unregistered };
}

/** Whether a draft differs from the published steps. */
export function changed(draft: readonly PipelineStep[], published: readonly PipelineStep[]) {
  return JSON.stringify(draft) !== JSON.stringify(published);
}
