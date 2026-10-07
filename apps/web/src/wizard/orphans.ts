/**
 * The clients' half of manifest rule 6 (specs/README.md; architecture §7): a new version must not
 * remove an option, level or label that annotations use. Those IDs live inside encrypted bodies,
 * so before publishing, the admin's app decrypts the current revision of every live annotation of
 * each task that loses some, and counts the bodies that name them. The server checks the rest of
 * rule 6 (tasks removed or redefined).
 *
 * What a type's config defines and what its bodies use come from its plugin (`references`);
 * types this app has no plugin for are left to the server.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { AnnotationTypePlugin, PluginRegistry } from "@yggdrasil/plugin-api";
import { writerOf } from "../annotate/api.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";
import type { DraftProblem } from "./manifest.ts";
import { parseManifest } from "./manifest.ts";

/** IDs a task of the draft no longer defines, though the published version did. */
export interface Removal {
  readonly taskId: string;
  /** The task's index in the draft. */
  readonly index: number;
  readonly type: string;
  readonly ids: readonly string[];
}

/** How many live annotations of a task use each removed ID. */
export interface Uses {
  readonly removal: Removal;
  /** Annotations using each removed ID that any does; IDs nobody uses are left out. */
  readonly counts: ReadonlyMap<string, number>;
  /**
   * Annotations whose payload could not be decrypted or whose body does not match its type: they
   * might use a removed ID, so they block the removal too.
   */
  readonly unreadable: number;
}

type Holder = Record<string, unknown>;

const tasksOf = (text: string): Holder[] => {
  const tasks = parseManifest(text)?.tasks;
  return Array.isArray(tasks)
    ? tasks.filter((task): task is Holder => typeof task === "object" && task !== null)
    : [];
};

/** The IDs `config` defines for bodies, or undefined when it is not a valid config. */
function defined(plugin: AnnotationTypePlugin, config: unknown): readonly string[] | undefined {
  const checked = plugin.config.validate(config ?? {});
  return checked.ok ? plugin.references?.defined(checked.value) : undefined;
}

/**
 * The options, levels and labels the draft removes from tasks it keeps with the same type. Tasks
 * removed or retyped are the server's to check.
 */
export function removedReferences(
  published: string,
  draft: string,
  registry: PluginRegistry,
): Removal[] {
  const before = new Map<string, Holder>();
  for (const task of tasksOf(published)) {
    if (typeof task.id === "string" && !before.has(task.id)) before.set(task.id, task);
  }
  const removals: Removal[] = [];
  tasksOf(draft).forEach((task, index) => {
    const old = typeof task.id === "string" ? before.get(task.id) : undefined;
    if (!old || typeof task.type !== "string" || old.type !== task.type) return;
    const plugin = registry.annotationType(task.type);
    if (!plugin?.references) return;
    const kept = defined(plugin, task.config);
    const had = defined(plugin, old.config);
    if (!kept || !had) return;
    const ids = had.filter((id) => !kept.includes(id));
    if (ids.length > 0) removals.push({ taskId: task.id as string, index, type: task.type, ids });
  });
  return removals;
}

const PAGE = 1000;

/**
 * Counts the uses of each removal's IDs in the live annotations of its task, decrypting their
 * payloads in the crypto worker page by page.
 */
export async function countUses(
  queryClient: QueryClient,
  projectId: string,
  removals: readonly Removal[],
  registry: PluginRegistry,
): Promise<Uses[]> {
  if (removals.length === 0) return [];
  // The worker needs the project's epoch keys, older epochs included.
  await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  const worker = keyWorker();
  const results: Uses[] = [];
  for (const removal of removals) {
    const plugin = registry.annotationType(removal.type);
    const references = plugin?.references;
    const counts = new Map<string, number>();
    let unreadable = 0;
    let cursor: string | null = null;
    do {
      const page: Schemas["AnnotationPage"] = unwrap(
        await api.GET("/v1/projects/{project_id}/annotations", {
          params: {
            path: { project_id: projectId },
            query: { task: removal.taskId, limit: PAGE, ...(cursor && { cursor }) },
          },
        }),
      );
      const opened = await worker.openAnnotations(
        projectId,
        page.items.map(({ id, revision, target, task, provenance, payload }) => ({
          id,
          revision,
          target,
          task,
          writer: writerOf(provenance),
          payload,
        })),
      );
      for (const result of opened) {
        const body = "payload" in result ? plugin?.body.validate(result.payload.body) : undefined;
        if (!body?.ok || !references) {
          unreadable++;
          continue;
        }
        const used = new Set(references.used(body.value));
        for (const id of removal.ids) {
          if (used.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
      cursor = page.next;
    } while (cursor);
    if (counts.size > 0 || unreadable > 0) results.push({ removal, counts, unreadable });
  }
  return results;
}

/** The blocked removals as draft problems on each task's config. */
export function usesProblems(uses: readonly Uses[]): DraftProblem[] {
  return uses.flatMap(({ removal, counts, unreadable }) => {
    const pointer = `/tasks/${removal.index}/config`;
    const problems: DraftProblem[] = [...counts].map(([id, count]) => ({
      pointer,
      code: "orphan",
      source: "uses",
      detail: `${count} annotation(s) use ${id}`,
      uses: { id, count },
    }));
    if (unreadable > 0) {
      problems.push({
        pointer,
        code: "orphan",
        source: "uses",
        detail: `${unreadable} annotation(s) could not be read`,
        uses: { count: unreadable },
      });
    }
    return problems;
  });
}
