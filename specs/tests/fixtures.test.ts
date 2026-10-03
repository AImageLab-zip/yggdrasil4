// Validates every fixture and template against its schema. tests/test_fixtures.py asserts the same
// verdicts with Python `jsonschema`.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { schemas, typeSchemaId, validate } from "../src/index.ts";

const root = path.resolve(import.meta.dirname, "..");
const readJson = (file: string): unknown => JSON.parse(readFileSync(path.join(root, file), "utf8"));

type Case = { schemaId: string; file: string; valid: boolean };

/** `fixtures/<schema path>/{valid,invalid}/*.json`, where `<schema path>.schema.json` exists. */
function fixtureCases(dir = "fixtures"): Case[] {
  const cases: Case[] = [];
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sub = `${dir}/${entry.name}`;
    if (entry.name !== "valid" && entry.name !== "invalid") {
      cases.push(...fixtureCases(sub));
      continue;
    }
    const schemaFile = `${dir.slice("fixtures/".length)}.schema.json`;
    const { $id } = readJson(schemaFile) as { $id: string };
    for (const file of readdirSync(path.join(root, sub)).filter((f) => f.endsWith(".json"))) {
      cases.push({ schemaId: $id, file: `${sub}/${file}`, valid: entry.name === "valid" });
    }
  }
  return cases;
}

const templateCases: Case[] = readdirSync(path.join(root, "templates"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ schemaId: "urn:ygg:schema:manifest:1", file: `templates/${f}`, valid: true }));

const cases = [...fixtureCases(), ...templateCases].sort((a, b) => a.file.localeCompare(b.file));

describe("fixtures", () => {
  it.each(cases)("$file", ({ schemaId, file, valid }) => {
    const result = validate(schemaId, readJson(file));
    if (valid) expect(result.ok ? [] : result.errors).toEqual([]);
    else expect(result.ok).toBe(false);
  });

  it("cover every document schema with valid and invalid fixtures", () => {
    const covered = (valid: boolean) =>
      new Set(
        cases
          .filter((c) => c.valid === valid && c.file.startsWith("fixtures/"))
          .map((c) => c.schemaId),
      );
    const documents = Object.keys(schemas).filter((id) => id !== "urn:ygg:schema:common:1");
    expect(documents.filter((id) => !covered(true).has(id))).toEqual([]);
    expect(documents.filter((id) => !covered(false).has(id))).toEqual([]);
  });

  it("include all four starter templates", () => {
    expect(templateCases).toHaveLength(4);
  });
});

describe("typeSchemaId", () => {
  it("maps built-in type refs to their schemas", () => {
    expect(typeSchemaId("ygg.value.number@1", "body")).toBe(
      "urn:ygg:schema:types:ygg.value.number:body:1",
    );
    expect(typeSchemaId("ygg.geometry.box@1", "config")).toBe(
      "urn:ygg:schema:types:ygg.geometry.box:config:1",
    );
  });

  it("returns undefined for unknown types and majors", () => {
    expect(typeSchemaId("ygg.value.number@2", "body")).toBeUndefined();
    expect(typeSchemaId("org.example.thing@1", "body")).toBeUndefined();
    expect(typeSchemaId("not a ref", "body")).toBeUndefined();
  });
});

describe("validate", () => {
  it("validates definitions by JSON pointer", () => {
    expect(
      validate("urn:ygg:schema:common:1#/$defs/uuid", "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77").ok,
    ).toBe(true);
    expect(
      validate("urn:ygg:schema:common:1#/$defs/uuid", "0192f0c4-7d1e-4a51-9b3e-5c2a1f0e8d77").ok,
    ).toBe(false);
  });

  it("rejects unknown schema IDs", () => {
    expect(() => validate("urn:ygg:schema:nope:1", {})).toThrow("unknown schema");
  });

  it("compiles nothing at runtime, so a CSP without 'unsafe-eval' holds", () => {
    const code = readFileSync(path.join(root, "src/generated/validators.ts"), "utf8");
    expect(code).not.toMatch(/new Function|\beval\(|\brequire\(/);
    // Only types come from Ajv's compiler package.
    const source = readFileSync(path.join(root, "src/validate.ts"), "utf8");
    expect(source.match(/^import .* from "ajv.*";$/gm)).toEqual([
      'import type { ErrorObject } from "ajv";',
    ]);
  });
});
