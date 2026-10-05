/**
 * Job parameters from a descriptor's JSON Schema (spec §10: "rendered automatically as a form").
 * Schemas are read, never compiled (the CSP forbids `eval`): the form covers an object of
 * booleans, numbers, integers, strings and enums, each with its title, description, default and
 * bounds. A schema with any other property is edited as JSON text instead; the processor
 * validates what it receives either way.
 */

export type ParameterKind = "boolean" | "number" | "integer" | "string" | "enum";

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

function fieldOf(key: string, schema: Schema, required: boolean): ParameterField | null {
  const base = {
    key,
    label: str(schema.title) ?? key,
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
  | "option";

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
  }
}
