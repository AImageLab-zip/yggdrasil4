/**
 * Clinical-form filters of the worklist (spec §12, WP-73): one control per field of the manifest's
 * clinical form, by what its type's answers compare as (`conditionValue`): a choice among the
 * field's options, a number range, or text the answer contains. They become the index's
 * `FormFilter` predicates, combined with the pseudonym search and the site filter.
 *
 * Choices and ranges are kept in the URL (`?form=`), so a reload or a shared link keeps them;
 * "contains" text stays in the page, like the pseudonym search, since typed text may itself be
 * patient data and a URL reaches server logs and browser history.
 */
import type { AnnotationTypePlugin, PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest, Name } from "@yggdrasil/specs";
import type { FormFilter } from "../data/projectIndex.ts";

/** A filter kept in the URL: an option ID (`yes`/`no` for yes/no fields), or a number range. */
export type UrlFormFilter =
  | { readonly choice: string }
  | { readonly min?: number; readonly max?: number };

/** The URL's filters, by clinical form field ID. */
export type UrlFormFilters = Readonly<Record<string, UrlFormFilter>>;

/** How a field is filtered, from its type. */
export type FormFilterControl =
  | {
      readonly kind: "choice";
      readonly field: string;
      readonly name: Name;
      /** The options, in config order; `yes`/`no` for yes/no fields (`boolean`). */
      readonly options: readonly { readonly id: string; readonly name: Name }[];
      readonly boolean: boolean;
    }
  | { readonly kind: "range"; readonly field: string; readonly name: Name }
  | { readonly kind: "text"; readonly field: string; readonly name: Name };

const BOOLEAN_TYPE = "ygg.classification.boolean";
const NUMBER_TYPE = "ygg.value.number";

/** The control of one field, or null when its type's answers cannot be compared. */
function controlOf(
  field: { id: string; name: Name; type: string; config?: unknown },
  plugin: AnnotationTypePlugin | undefined,
): FormFilterControl | null {
  if (!plugin?.conditionValue) return null;
  const base = { field: field.id, name: field.name };
  if (plugin.id === BOOLEAN_TYPE) {
    return {
      ...base,
      kind: "choice",
      boolean: true,
      options: [
        { id: "yes", name: "yes" },
        { id: "no", name: "no" },
      ],
    };
  }
  if (plugin.id === NUMBER_TYPE) return { ...base, kind: "range" };
  if (plugin.references && plugin.guidelines) {
    let options: readonly { id: string; name: Name }[] = [];
    try {
      options = plugin.guidelines.items(field.config ?? {}).map(({ id, name }) => ({ id, name }));
    } catch {
      options = [];
    }
    return { ...base, kind: "choice", boolean: false, options };
  }
  return { ...base, kind: "text" };
}

/** The worklist's filter controls for `manifest`'s clinical form, in form order. */
export function formFilterControls(
  manifest: Manifest | undefined,
  registry: PluginRegistry,
): FormFilterControl[] {
  const fields = manifest?.structure?.clinicalForm ?? [];
  return fields.flatMap((field) => {
    const control = controlOf(field, registry.annotationType(field.type));
    return control ? [control] : [];
  });
}

/** The value an answer compares as, or undefined when unanswered or unreadable. */
function compared(
  plugin: AnnotationTypePlugin | undefined,
  body: Readonly<Record<string, unknown>> | undefined,
) {
  if (body === undefined || !plugin?.conditionValue) return undefined;
  try {
    return plugin.conditionValue(body);
  } catch {
    return undefined;
  }
}

/**
 * The index predicates of the URL's filters and the page's "contains" texts, for the fields the
 * controls know (others are ignored: a filter of a field the manifest no longer has). Unanswered
 * fields match no filter.
 */
export function formPredicates(
  controls: readonly FormFilterControl[],
  types: ReadonlyMap<string, AnnotationTypePlugin | undefined>,
  url: UrlFormFilters,
  texts: Readonly<Record<string, string>>,
): Record<string, FormFilter> {
  const predicates: Record<string, FormFilter> = {};
  for (const control of controls) {
    const plugin = types.get(control.field);
    if (control.kind === "text") {
      const wanted = texts[control.field]?.trim().toLocaleLowerCase();
      if (!wanted) continue;
      predicates[control.field] = (body) => {
        const value = compared(plugin, body);
        if (value === undefined) return false;
        const shown = Array.isArray(value) ? value.join(" ") : String(value);
        return shown.toLocaleLowerCase().includes(wanted);
      };
      continue;
    }
    const filter = url[control.field];
    if (!filter) continue;
    if (control.kind === "choice" && "choice" in filter) {
      const wanted: string | boolean = control.boolean ? filter.choice === "yes" : filter.choice;
      predicates[control.field] = (body) => {
        const value = compared(plugin, body);
        return Array.isArray(value) ? value.includes(String(wanted)) : value === wanted;
      };
    } else if (control.kind === "range" && !("choice" in filter)) {
      const { min, max } = filter;
      if (min === undefined && max === undefined) continue;
      predicates[control.field] = (body) => {
        const value = compared(plugin, body);
        if (typeof value !== "number") return false;
        return (min === undefined || value >= min) && (max === undefined || value <= max);
      };
    }
  }
  return predicates;
}

/** The type plugin of each clinical form field, by field ID. */
export function fieldTypes(
  manifest: Manifest | undefined,
  registry: PluginRegistry,
): Map<string, AnnotationTypePlugin | undefined> {
  return new Map(
    (manifest?.structure?.clinicalForm ?? []).map((field) => [
      field.id,
      registry.annotationType(field.type),
    ]),
  );
}

const FIELD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The URL's `form` search parameter, keeping only well-formed filters (the route's validator). */
export function parseUrlFormFilters(value: unknown): UrlFormFilters | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const filters: Record<string, UrlFormFilter> = {};
  for (const [field, filter] of Object.entries(value)) {
    if (!FIELD_ID.test(field) || typeof filter !== "object" || filter === null) continue;
    const { choice, min, max } = filter as Record<string, unknown>;
    if (typeof choice === "string" && FIELD_ID.test(choice)) {
      filters[field] = { choice };
      continue;
    }
    const range: { min?: number; max?: number } = {};
    if (typeof min === "number" && Number.isFinite(min)) range.min = min;
    if (typeof max === "number" && Number.isFinite(max)) range.max = max;
    if (range.min !== undefined || range.max !== undefined) filters[field] = range;
  }
  return Object.keys(filters).length > 0 ? filters : undefined;
}

/** `filters` with `field`'s filter replaced, or removed when `filter` is undefined. */
export function withUrlFilter(
  filters: UrlFormFilters | undefined,
  field: string,
  filter: UrlFormFilter | undefined,
): UrlFormFilters | undefined {
  const next: Record<string, UrlFormFilter> = { ...filters };
  if (filter === undefined) delete next[field];
  else next[field] = filter;
  return Object.keys(next).length > 0 ? next : undefined;
}
