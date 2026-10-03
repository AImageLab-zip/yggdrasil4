import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import { type SchemaId, type SchemaTypes, schemas } from "./generated/schemas.ts";

export type { ErrorObject };

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ErrorObject[] };

/** Schemas with a TS type: every schema except the shared definitions. */
export type DocumentSchemaId = keyof SchemaTypes;

const ajv = new Ajv2020({
  strict: true,
  allErrors: true,
  // `common/v1#/$defs/scalar` is a union of primitive types.
  allowUnionTypes: true,
  // Conditional branches (`if`/`then`/`else`) constrain the enclosing object without restating
  // its type or its properties.
  strictRequired: false,
  strictTypes: false,
  schemas: Object.values(schemas),
});

/**
 * Validates `data` against the schema with `$id` `id`. A JSON pointer fragment selects a
 * definition, for example `urn:ygg:schema:common:1#/$defs/uuid`.
 */
export function validate<K extends DocumentSchemaId>(
  id: K,
  data: unknown,
): ValidationResult<SchemaTypes[K]>;
export function validate(id: string, data: unknown): ValidationResult<unknown>;
export function validate(id: string, data: unknown): ValidationResult<unknown> {
  const check = ajv.getSchema(id);
  if (!check) throw new Error(`unknown schema ${id}`);
  return check(data) ? { ok: true, value: data } : { ok: false, errors: check.errors ?? [] };
}

/** `ygg.value.number@1`, `body` → `urn:ygg:schema:types:ygg.value.number:body:1`, if that schema exists. */
export function typeSchemaId(typeRef: string, part: "body" | "config"): SchemaId | undefined {
  const match = /^([a-z][a-z0-9.-]*)@([1-9][0-9]*)$/.exec(typeRef);
  if (!match) return undefined;
  const id = `urn:ygg:schema:types:${match[1]}:${part}:${match[2]}`;
  return id in schemas ? (id as SchemaId) : undefined;
}
