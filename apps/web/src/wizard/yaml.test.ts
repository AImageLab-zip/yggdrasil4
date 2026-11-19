import { describe, expect, it } from "vitest";
import { serialize } from "./manifest.ts";
import { importedManifest, manifestYaml } from "./yaml.ts";

const manifest = {
  tasks: [{ id: "grade", name: "Grade: low or high", config: { options: [{ id: "1" }] } }],
  manifestVersion: 2,
  modalities: [{ id: "ct", name: "CT" }],
};

describe("manifest YAML", () => {
  it("writes members in schema order", () => {
    const yaml = manifestYaml(JSON.stringify(manifest));
    expect(yaml.split("\n")[0]).toBe("manifestVersion: 2");
    expect(yaml).toContain('name: "Grade: low or high"');
  });

  it("reads its own YAML back as the canonical JSON", () => {
    const json = serialize(manifest);
    expect(importedManifest(manifestYaml(json))).toBe(json);
  });

  it("keeps imported JSON byte for byte", () => {
    const text = '{\t"manifestVersion": 1, "tasks": []}';
    expect(importedManifest(text)).toBe(text);
  });

  it("reads YAML strings literally and refuses what is not an object", () => {
    expect(importedManifest("manifestVersion: 1\ndate: 2026-11-19\n")).toBe(
      serialize({ manifestVersion: 1, date: "2026-11-19" }),
    );
    expect(importedManifest("- a\n- b\n")).toBeUndefined();
    expect(importedManifest("a: [")).toBeUndefined();
  });
});
