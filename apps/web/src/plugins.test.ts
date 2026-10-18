// @vitest-environment node
// The built-in registry, and manifest rule 3 against the shared fixtures that the API's pytest
// suite also runs (`specs/fixtures/manifest-rules/3-*.json`).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pluginRuleProblems } from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { registry } from "./plugins.ts";

const specs = path.resolve(import.meta.dirname, "../../../specs");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as unknown;

interface RuleFixture {
  /** The latest published version, for withdrawn types. */
  previous?: Manifest;
  manifest: Manifest;
  problems: { pointer: string; code: string }[];
}

const rules = path.join(specs, "fixtures/manifest-rules");
const fixtures = readdirSync(rules)
  .filter((file) => file.startsWith("3-"))
  .map((file) => ({ file, fixture: read(path.join(rules, file)) as RuleFixture }));
const key = (p: { pointer: string; code: string }) => `${p.pointer} ${p.code}`;

describe("built-in plugins", () => {
  it("register the MVP modalities and types", () => {
    expect(registry.modalities().map((m) => m.descriptor.id)).toEqual([
      "ygg.volume",
      "ygg.image2d",
      "ygg.video",
      "ygg.slide",
      "ygg.ultrasound",
      "ygg.mesh",
      "ygg.signal",
      "ygg.forms",
    ]);
    // WP-83 added nine geometry types (measurements and the remaining shapes), WP-84 ontology
    // terms and attachments (relations withdrawn on 16 October 2026), WP-87 intervals and frame tags, WP-90 mesh regions, WP-91
    // signal intervals and events.
    expect(registry.annotationTypes()).toHaveLength(26);
    // Every type has an editor or needs none (boolean), so the wizard can configure it.
    const editorless = registry.annotationTypes().filter((type) => !type.configEditor);
    expect(editorless.map((type) => type.id)).toEqual(["ygg.classification.boolean"]);
  });

  it.each(fixtures)("check rule 3: $file", ({ fixture }) => {
    const found = pluginRuleProblems(fixture.manifest, registry, fixture.previous);
    expect(found.map(key).sort()).toEqual(fixture.problems.map(key).sort());
  });

  it("accept the starter templates", () => {
    const templates = path.join(specs, "templates");
    for (const file of readdirSync(templates)) {
      const manifest = read(path.join(templates, file)) as Manifest;
      expect(pluginRuleProblems(manifest, registry), file).toEqual([]);
    }
  });
});
