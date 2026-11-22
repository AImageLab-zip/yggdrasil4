/**
 * The manifest as YAML, for people: Settings and Review show it, Export writes it and Import
 * reads it. The draft, storage and the API stay JSON (`manifest.ts`): YAML is converted both ways
 * here, with the core schema (no dates or other implicit types) and no aliases.
 */
import { parse, stringify } from "yaml";
import { parseManifest, serialize } from "./manifest.ts";

/** The manifest's canonical JSON text as YAML; the text itself when it is not a JSON object. */
export function manifestYaml(json: string): string {
  const manifest = parseManifest(json);
  if (!manifest) return json;
  // Through the canonical layout, so members come in schema order.
  const ordered = JSON.parse(serialize(manifest)) as unknown;
  return stringify(ordered, { lineWidth: 0, aliasDuplicateObjects: false }).trimEnd();
}

/**
 * An imported file's text as manifest JSON: JSON as it is (byte for byte), YAML converted to
 * the canonical JSON layout. Undefined when it is neither, or not an object.
 */
export function importedManifest(text: string): string | undefined {
  try {
    JSON.parse(text);
    return text;
  } catch {
    // Not JSON: try YAML.
  }
  try {
    const value: unknown = parse(text, { schema: "core", maxAliasCount: 0 });
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return serialize(value as Record<string, unknown>);
  } catch {
    return undefined;
  }
}
