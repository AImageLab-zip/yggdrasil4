/**
 * Job parameters from a descriptor's JSON Schema (spec §10: "rendered automatically as a form").
 * Schemas are read, never compiled (the CSP forbids `eval`): the form covers an object of
 * booleans, numbers, integers, strings, enums and lists of strings (free, or picked from the
 * items' enum), each with its title, description, default and bounds. A schema with any other
 * property is edited as JSON text instead; the processor validates what it receives either way.
 */

export type ParameterKind = "boolean" | "number" | "integer" | "string" | "enum" | "strings";

export interface ParameterField {
  readonly key: string;
  readonly kind: ParameterKind;
  readonly label: string;
  readonly description?: string;
  readonly required: boolean;
  readonly default?: unknown;
  readonly options?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Of a list of strings: the values its items may take (the items' enum); absent: any string. */
  readonly itemOptions?: readonly string[];
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
}

/** A form over the schema's properties, or `json` when some property needs more than a form. */
export type ParameterForm =
  | { readonly kind: "form"; readonly fields: readonly ParameterField[] }
  | { readonly kind: "json"; readonly required: readonly string[] };

type Schema = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

const ARRAY_KEYS = [
  "type",
  "items",
  "title",
  "description",
  "default",
  "minItems",
  "maxItems",
  "uniqueItems",
];

/**
 * The list-of-strings part of a field, or null for an array the form does not cover: items that
 * are not plain strings (an enum of strings at most), or any other keyword on the array.
 */
function stringsOf(
  schema: Schema,
): Pick<ParameterField, "itemOptions" | "minItems" | "maxItems" | "uniqueItems"> | null {
  const { items } = schema;
  if (!Object.keys(schema).every((key) => ARRAY_KEYS.includes(key))) return null;
  if (!isObject(items) || items.type !== "string") return null;
  if (!Object.keys(items).every((key) => key === "type" || key === "enum")) return null;
  if ("enum" in items && !(isStrings(items.enum) && items.enum.length > 0)) return null;
  if ("default" in schema && !isStrings(schema.default)) return null;
  if ("uniqueItems" in schema && typeof schema.uniqueItems !== "boolean") return null;
  return {
    ...(isStrings(items.enum) && { itemOptions: items.enum }),
    ...(num(schema.minItems) !== undefined && { minItems: num(schema.minItems) }),
    ...(num(schema.maxItems) !== undefined && { maxItems: num(schema.maxItems) }),
    ...(schema.uniqueItems === true && { uniqueItems: true }),
  };
}

/**
 * A property's label when its schema gives no title: its key as words (`min_size`, `minSize` →
 * "Min size"), never the raw key.
 */
export function keyLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

function fieldOf(key: string, schema: Schema, required: boolean): ParameterField | null {
  const base = {
    key,
    label: str(schema.title) ?? keyLabel(key),
    required,
    ...(str(schema.description) && { description: str(schema.description) }),
    ...("default" in schema && { default: schema.default }),
  };
  const options = schema.enum;
  if (Array.isArray(options)) {
    if (
      options.length === 0 ||
      !options.every((o) => ["string", "number", "boolean"].includes(typeof o))
    ) {
      return null;
    }
    return { ...base, kind: "enum", options: options as (string | number | boolean)[] };
  }
  if (schema.const !== undefined) return null;
  switch (schema.type) {
    case "boolean":
      return { ...base, kind: "boolean" };
    case "number":
    case "integer":
      return {
        ...base,
        kind: schema.type,
        ...(num(schema.minimum) !== undefined && { minimum: num(schema.minimum) }),
        ...(num(schema.maximum) !== undefined && { maximum: num(schema.maximum) }),
        ...(num(schema.exclusiveMinimum) !== undefined && {
          exclusiveMinimum: num(schema.exclusiveMinimum),
        }),
        ...(num(schema.exclusiveMaximum) !== undefined && {
          exclusiveMaximum: num(schema.exclusiveMaximum),
        }),
      };
    case "string":
      if (schema.pattern !== undefined || schema.format !== undefined) return null;
      return {
        ...base,
        kind: "string",
        ...(num(schema.minLength) !== undefined && { minLength: num(schema.minLength) }),
        ...(num(schema.maxLength) !== undefined && { maxLength: num(schema.maxLength) }),
      };
    case "array": {
      const strings = stringsOf(schema);
      return strings && { ...base, kind: "strings", ...strings };
    }
    default:
      return null;
  }
}

/** The form for `schema` (a descriptor's `parameters`; none means no parameters). */
export function parameterForm(schema: Schema | undefined): ParameterForm {
  if (!schema) return { kind: "form", fields: [] };
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === "string")
    : [];
  const properties = isObject(schema.properties) ? schema.properties : {};
  const supported = Object.keys(schema).every((key) =>
    [
      "$schema",
      "type",
      "properties",
      "required",
      "additionalProperties",
      "title",
      "description",
    ].includes(key),
  );
  const fields: ParameterField[] = [];
  for (const [key, property] of Object.entries(properties)) {
    const field = isObject(property) ? fieldOf(key, property, required.includes(key)) : null;
    if (!field) return { kind: "json", required };
    fields.push(field);
  }
  if (!supported || required.some((key) => !(key in properties))) return { kind: "json", required };
  return { kind: "form", fields };
}

/** The form's starting values: each field's default. */
export function initialValues(form: ParameterForm): Record<string, unknown> {
  if (form.kind === "json") return {};
  return Object.fromEntries(
    form.fields.flatMap((field) =>
      field.default === undefined ? [] : [[field.key, field.default]],
    ),
  );
}

export type ParameterProblem =
  | "required"
  | "type"
  | "integer"
  | "minimum"
  | "maximum"
  | "length"
  | "option"
  | "tooFew"
  | "tooMany"
  | "duplicate";

/** What is wrong with each field's value (absent values are fine unless required). */
export function parameterProblems(
  form: ParameterForm,
  values: Readonly<Record<string, unknown>>,
): Map<string, ParameterProblem> {
  const problems = new Map<string, ParameterProblem>();
  if (form.kind === "json") {
    for (const key of form.required) if (values[key] === undefined) problems.set(key, "required");
    return problems;
  }
  for (const field of form.fields) {
    const value = values[field.key];
    if (value === undefined) {
      if (field.required) problems.set(field.key, "required");
      continue;
    }
    const problem = valueProblem(field, value);
    if (problem) problems.set(field.key, problem);
  }
  return problems;
}

function valueProblem(field: ParameterField, value: unknown): ParameterProblem | null {
  switch (field.kind) {
    case "boolean":
      return typeof value === "boolean" ? null : "type";
    case "enum":
      return field.options?.includes(value as string | number | boolean) ? null : "option";
    case "string": {
      if (typeof value !== "string") return "type";
      const length = [...value].length;
      if (field.minLength !== undefined && length < field.minLength) return "length";
      if (field.maxLength !== undefined && length > field.maxLength) return "length";
      return null;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return "type";
      if (field.kind === "integer" && !Number.isInteger(value)) return "integer";
      if (field.minimum !== undefined && value < field.minimum) return "minimum";
      if (field.exclusiveMinimum !== undefined && value <= field.exclusiveMinimum) return "minimum";
      if (field.maximum !== undefined && value > field.maximum) return "maximum";
      if (field.exclusiveMaximum !== undefined && value >= field.exclusiveMaximum) return "maximum";
      return null;
    }
    case "strings": {
      if (!isStrings(value)) return "type";
      const options = field.itemOptions;
      if (options && !value.every((item) => options.includes(item))) return "option";
      if (field.minItems !== undefined && value.length < field.minItems) return "tooFew";
      if (field.maxItems !== undefined && value.length > field.maxItems) return "tooMany";
      if (field.uniqueItems && new Set(value).size < value.length) return "duplicate";
      return null;
    }
  }
}

/** The list a text field holds: its values are separated by commas; an empty field is no value. */
export function parseStrings(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}
