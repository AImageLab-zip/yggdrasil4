import type { ErrorObject } from "ajv";
import { type SchemaId, type SchemaTypes, schemas } from "./generated/schemas.ts";
import { validators as generated } from "./generated/validators.ts";

export type { ErrorObject };

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ErrorObject[] };

/** Schemas with a TS type: every schema except the shared definitions. */
export type DocumentSchemaId = keyof SchemaTypes;

type Validator = ((data: unknown) => boolean) & { errors?: ErrorObject[] | null };

/** Ajv standalone code emitted by `make gen`: nothing compiles at runtime, so a strict CSP holds. */
const validators: Readonly<Record<string, Validator>> = generated;

/**
 * Validates `data` against the schema with `$id` `id`. A JSON pointer fragment selects a top-level
 * definition, for example `urn:ygg:schema:common:1#/$defs/uuid`.
 */
export function validate<K extends DocumentSchemaId>(
  id: K,
  data: unknown,
): ValidationResult<SchemaTypes[K]>;
export function validate(id: string, data: unknown): ValidationResult<unknown>;
export function validate(id: string, data: unknown): ValidationResult<unknown> {
  const check = validators[id];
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
