import type { AnnotationTypePlugin, PluginRegistry } from "@yggdrasil/plugin-api";
import { stable } from "./diff.ts";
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
