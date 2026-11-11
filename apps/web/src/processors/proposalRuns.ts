/**
 * A processor's runs (the parameters it wrote results with) as admins choose the one whose
 * proposals readers are offered: each run named by the parameters that differ from the
 * descriptor's defaults.
 */

type Schema = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => same(item, b[i]))
    );
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length && keys.every((key) => key in b && same(a[key], b[key]))
    );
  }
  return Object.is(a, b);
}

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  return JSON.stringify(value);
}

/** A job's parameters' JSON text as an object (no text: none); null for anything else. */
export function parseParameters(text: string): Record<string, unknown> | null {
  if (text === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? { ...parsed } : null;
  } catch {
    return null;
  }
}

/**
 * The parameters whose value differs from the default of `schema` (a descriptor's
 * `parameters`), as `title: value` pairs: in the schema's order, then those it does not list.
 * An absent parameter takes its default. Empty: the default parameters.
 */
export function changedParameters(
  schema: Schema | undefined,
  parameters: Readonly<Record<string, unknown>>,
): string[] {
  const properties = isObject(schema?.properties) ? schema.properties : {};
  const keys = [
    ...Object.keys(properties),
    ...Object.keys(parameters).filter((key) => !(key in properties)),
  ];
  return keys.flatMap((key) => {
    if (!(key in parameters)) return [];
    const property = properties[key];
    const value = parameters[key];
    if (isObject(property) && "default" in property && same(value, property.default)) return [];
    const title =
      isObject(property) && typeof property.title === "string" && property.title !== ""
        ? property.title
        : key;
    return [`${title}: ${valueText(value)}`];
  });
}

/** A run named by its parameters' hash, when they cannot be opened. */
export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}
