/**
 * The clients' half of manifest rule 6 (specs/README.md; architecture §3): a new version must not
 * remove an option, level or label that annotations use. Those IDs live inside encrypted bodies,
 * so before publishing, the admin's app decrypts the current revision of every live annotation of
 * each task that loses some, and counts the bodies that name them. The server checks the rest of
 * rule 6 (tasks removed or redefined).
 *
 * Clinical form fields (WP-62) are checked the same way against the patients' form values, which
 * live in their encrypted metadata and which the project index holds decrypted: a field that
 * patients answered may not be removed or change its type, nor lose an option or level an answer
 * names. The server sees none of this.
 *
 * What a type's config defines and what its bodies use come from its plugin (`references`). A
 * type this app has no plugin for cannot be read: any change to its config is blocked while
 * annotations (or answers) use the task (or field).
 */
import type { QueryClient } from "@tanstack/react-query";
import type { AnnotationTypePlugin, PluginRegistry } from "@yggdrasil/plugin-api";
import { encryptedPayload } from "../annotate/api.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { stable } from "./diff.ts";
import type { DraftProblem } from "./manifest.ts";
import { parseManifest } from "./manifest.ts";

/**
 * What the draft takes from a task (whose annotations hold the uses) or a clinical form field
 * (whose uses are the patients' form values).
 */
export interface Removal {
  readonly holder: "task" | "field";
  /** The task's or field's ID. */
  readonly id: string;
  /** Its index in the draft; -1 for a field the draft removes. */
  readonly index: number;
  /** The published type. */
  readonly type: string;
  /**
   * `items`: `ids` are the options, levels or labels its config no longer defines.
   * `unknown`: this app has no plugin for the type, and its config changed: any use blocks.
   * `whole`: a field removed or given another type: any answer blocks (tasks: the server's).
   */
  readonly kind: "items" | "unknown" | "whole";
  readonly ids: readonly string[];
}

/** How a removal is used. */
export interface Uses {
  readonly removal: Removal;
  /** For `items`: uses of each removed ID that any use; IDs nobody uses are left out. */
  readonly counts: ReadonlyMap<string, number>;
  /** For `unknown` and `whole`: the task's live annotations, or the patients who answered. */
  readonly total: number;
  /**
   * Annotations (or patients' metadata) that could not be decrypted, or whose body does not
   * match its type: they might use a removed ID, so they block the removal too.
   */
  readonly unreadable: number;
}

type Holder = Record<string, unknown>;

const holders = (value: unknown): Holder[] =>
  Array.isArray(value)
    ? value.filter((item): item is Holder => typeof item === "object" && item !== null)
    : [];

const tasksOf = (text: string): Holder[] => holders(parseManifest(text)?.tasks);

const fieldsOf = (text: string): Holder[] => {
  const structure = parseManifest(text)?.structure;
  return typeof structure === "object" && structure !== null
    ? holders((structure as Holder).clinicalForm)
    : [];
};

function byId(items: readonly Holder[]): Map<string, Holder> {
  const found = new Map<string, Holder>();
  for (const item of items) {
    if (typeof item.id === "string" && !found.has(item.id)) found.set(item.id, item);
  }
  return found;
}

/** The IDs `config` defines for bodies, or undefined when it is not a valid config. */
function defined(plugin: AnnotationTypePlugin, config: unknown): readonly string[] | undefined {
  const checked = plugin.config.validate(config ?? {});
  return checked.ok ? plugin.references?.defined(checked.value) : undefined;
}

/** What the draft takes from an item it keeps with the same type, if anything. */
function kept(
  holder: Removal["holder"],
  old: Holder,
  item: Holder,
  index: number,
  registry: PluginRegistry,
): Removal | undefined {
  const type = item.type as string;
  const id = item.id as string;
  const plugin = registry.annotationType(type);
  if (!plugin) {
    return stable(old.config ?? {}) === stable(item.config ?? {})
      ? undefined
      : { holder, id, index, type, kind: "unknown", ids: [] };
  }
  if (!plugin.references) return undefined;
  const now = defined(plugin, item.config);
  const had = defined(plugin, old.config);
  if (!now || !had) return undefined;
  const ids = had.filter((x) => !now.includes(x));
  return ids.length > 0 ? { holder, id, index, type, kind: "items", ids } : undefined;
}

/**
 * The options, levels and labels the draft removes from tasks it keeps with the same type, and
 * config changes of tasks whose type has no plugin here (tasks removed or retyped are the
 * server's to check); and the clinical form fields it removes, retypes, or takes options or
 * levels from.
 */
export function removedReferences(
  published: string,
  draft: string,
  registry: PluginRegistry,
): Removal[] {
  const removals: Removal[] = [];
  const tasks = byId(tasksOf(published));
  tasksOf(draft).forEach((task, index) => {
    const old = typeof task.id === "string" ? tasks.get(task.id) : undefined;
    if (!old || typeof task.type !== "string" || old.type !== task.type) return;
    const removal = kept("task", old, task, index, registry);
    if (removal) removals.push(removal);
  });

  const fields = byId(fieldsOf(published));
  const draftFields = fieldsOf(draft);
  const remaining = new Set<string>();
  draftFields.forEach((field, index) => {
    const old = typeof field.id === "string" ? fields.get(field.id) : undefined;
    if (!old || typeof old.type !== "string") return;
    remaining.add(field.id as string);
    if (old.type !== field.type) {
      removals.push({
        holder: "field",
        id: field.id as string,
        index,
        type: old.type,
        kind: "whole",
        ids: [],
      });
      return;
    }
    const removal = kept("field", old, field, index, registry);
    if (removal) removals.push(removal);
  });
  for (const [id, old] of fields) {
    if (remaining.has(id) || typeof old.type !== "string") continue;
    removals.push({ holder: "field", id, index: -1, type: old.type, kind: "whole", ids: [] });
  }
  return removals;
}

/**
 * Counts the uses of clinical form removals in the patients of `index` (their decrypted
 * metadata). A patient row that could not be read counts against every removal.
 */
export function countFormUses(
  index: Pick<ProjectIndex, "patients" | "unreadable">,
  removals: readonly Removal[],
  registry: PluginRegistry,
): Uses[] {
  const unreadableRows = [...index.unreadable.values()].filter(
    (row) => row.kind === "patient",
  ).length;
  const results: Uses[] = [];
  for (const removal of removals) {
    if (removal.holder !== "field") continue;
    const plugin = registry.annotationType(removal.type);
    const counts = new Map<string, number>();
    let total = 0;
    let unreadable = unreadableRows;
    for (const patient of index.patients.values()) {
      const value = patient.meta.form?.[removal.id];
      if (value === undefined) continue;
      if (removal.kind !== "items") {
        total++;
        continue;
      }
      const body = plugin?.body.validate(value);
      if (!body?.ok || !plugin?.references) {
        unreadable++;
        continue;
      }
      const used = new Set(plugin.references.used(body.value));
      for (const id of removal.ids) {
        if (used.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    if (counts.size > 0 || total > 0 || unreadable > 0) {
      results.push({ removal, counts, total, unreadable });
    }
  }
  return results;
}

const PAGE = 1000;

/** Counts the uses of task removals in the live annotations of each task, decrypting them. */
async function countAnnotationUses(
  queryClient: QueryClient,
  projectId: string,
  removals: readonly Removal[],
  registry: PluginRegistry,
): Promise<Uses[]> {
  // The worker needs the project's epoch keys, older epochs included.
  await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  const worker = keyWorker();
  const results: Uses[] = [];
  for (const removal of removals) {
    const plugin = registry.annotationType(removal.type);
    const references = plugin?.references;
    const counts = new Map<string, number>();
    let total = 0;
    let unreadable = 0;
    let cursor: string | null = null;
    do {
      const page: Schemas["AnnotationPage"] = unwrap(
        await api.GET("/v1/projects/{project_id}/annotations", {
          params: {
            path: { project_id: projectId },
            query: { task: removal.id, limit: PAGE, ...(cursor && { cursor }) },
          },
        }),
      );
      if (removal.kind !== "items") {
        // Nothing to read: whatever they say, they use the task.
        total += page.items.length;
      } else {
        const opened = await worker.openAnnotations(projectId, page.items.map(encryptedPayload));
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
      }
      cursor = page.next;
    } while (cursor);
    if (counts.size > 0 || total > 0 || unreadable > 0) {
      results.push({ removal, counts, total, unreadable });
    }
  }
  return results;
}

/**
 * Counts the uses of each removal: in the live annotations of its task, decrypted in the crypto
 * worker page by page, or in the patients' clinical form values of the project index.
 */
export async function countUses(
  queryClient: QueryClient,
  projectId: string,
  removals: readonly Removal[],
  registry: PluginRegistry,
): Promise<Uses[]> {
  const tasks = removals.filter((removal) => removal.holder === "task");
  const fields = removals.filter((removal) => removal.holder === "field");
  const results =
    tasks.length > 0 ? await countAnnotationUses(queryClient, projectId, tasks, registry) : [];
  if (fields.length > 0) {
    const index = await queryClient.fetchQuery({ ...projectIndexQuery(projectId), staleTime: 0 });
    results.push(...countFormUses(index, fields, registry));
  }
  return results;
}

/** Where a removal's problems point: the config, the field's type, or the form. */
function pointerOf(removal: Removal): string {
  if (removal.holder === "task") return `/tasks/${removal.index}/config`;
  if (removal.index < 0) return "/structure/clinicalForm";
  const field = `/structure/clinicalForm/${removal.index}`;
  return removal.kind === "whole" ? `${field}/type` : `${field}/config`;
}

/** The blocked removals as draft problems on each task's config or form field. */
export function usesProblems(uses: readonly Uses[]): DraftProblem[] {
  return uses.flatMap(({ removal, counts, total, unreadable }) => {
    const pointer = pointerOf(removal);
    const { holder, kind, type } = removal;
    const problem = (detail: string, use: NonNullable<DraftProblem["uses"]>): DraftProblem => ({
      pointer,
      code: "orphan",
      source: "uses",
      detail,
      uses: use,
    });
    const problems: DraftProblem[] = [...counts].map(([id, count]) =>
      problem(`${count} use(s) of ${id}`, { holder, kind: "items", id, count }),
    );
    if (total > 0) {
      problems.push(
        kind === "unknown"
          ? problem(`${total} use(s) of ${removal.id}, of type ${type}`, {
              holder,
              kind,
              id: removal.id,
              type,
              count: total,
            })
          : problem(`${total} answer(s) of ${removal.id}`, {
              holder,
              kind: "whole",
              id: removal.id,
              count: total,
            }),
      );
    }
    if (unreadable > 0) {
      problems.push(
        problem(`${unreadable} could not be read`, {
          holder,
          kind: "unreadable",
          count: unreadable,
        }),
      );
    }
    return problems;
  });
}
