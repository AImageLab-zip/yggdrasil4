// The manifest rule fixtures (`fixtures/manifest-rules/`), which the API's pytest suite runs
// against the server's rules with the same expected problems. Rule 3 needs the plugin registry:
// `pluginRuleProblems` in `@yggdrasil/plugin-api` runs its fixtures in the web app's tests.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Manifest, manifestRuleProblems, validate } from "../src/index.ts";

const dir = path.resolve(import.meta.dirname, "../fixtures/manifest-rules");

interface RuleFixture {
  rule: number;
  description: string;
  latestVersion: number;
  epoch: number;
  manifest: Manifest;
  problems: { pointer: string; code: string }[];
}

const fixtures = readdirSync(dir)
  .filter((file) => file.endsWith(".json") && !file.startsWith("3-"))
  .sort()
  .map((file) => ({
    file,
    fixture: JSON.parse(readFileSync(path.join(dir, file), "utf8")) as RuleFixture,
  }));

const key = (p: { pointer: string; code: string }) => `${p.pointer} ${p.code}`;

describe("manifest rule fixtures", () => {
  it.each(fixtures)("$file", ({ file, fixture }) => {
    expect(file.startsWith(`${fixture.rule}-`)).toBe(true);
    // The rules apply to schema-valid manifests.
    const checked = validate("urn:ygg:schema:manifest:1", fixture.manifest);
    expect(checked.ok ? [] : checked.errors).toEqual([]);
    const found = manifestRuleProblems(fixture.manifest, fixture);
    expect(found.map(key).sort()).toEqual(fixture.problems.map(key).sort());
  });

  it("cover rules 1, 2, 4, 5 and 7", () => {
    expect([...new Set(fixtures.map(({ fixture }) => fixture.rule))].sort()).toEqual([
      1, 2, 4, 5, 7,
    ]);
  });

  it("accept the starter templates", () => {
    const templates = path.resolve(import.meta.dirname, "../templates");
    for (const file of readdirSync(templates)) {
      const manifest = JSON.parse(readFileSync(path.join(templates, file), "utf8")) as Manifest;
      expect(manifestRuleProblems(manifest, { latestVersion: 0, epoch: 0 })).toEqual([]);
    }
  });
});
