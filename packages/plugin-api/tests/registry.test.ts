import { describe, expect, it } from "vitest";
import {
  type AnnotationTypePlugin,
  type ModalityPlugin,
  PluginRegistry,
  parsePluginRef,
  pluginRef,
  specsSchema,
} from "../src/index.ts";

const modality = (version = "1.2.0", deid?: ModalityPlugin["deid"]): ModalityPlugin => ({
  descriptor: {
    id: "org.example.scope",
    version,
    name: "Scope",
    category: "microscopy",
    coordinateSpaces: ["pixel"],
    formats: [{ id: "tiff", name: "TIFF" }],
    deid: { profiles: ["strip"], options: ["keep-dates"] },
    annotationTypes: [],
  },
  deid: deid ?? {
    profiles: [{ id: "strip", name: "Strip", description: "Removes metadata." }],
    options: [
      { id: "keep-dates", name: "Keep dates", description: "Keeps dates.", default: false },
    ],
  },
});

const type = (id = "org.example.note", version = "2.0.1"): AnnotationTypePlugin => ({
  id,
  version,
  name: "Note",
  body: specsSchema("urn:ygg:schema:types:ygg.value.text:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.value.text:config:1"),
  levels: ["patient"],
  selector: { required: false },
  aggregation: "none",
});

describe("plugin refs", () => {
  it("parse id@major and reject anything else", () => {
    expect(parsePluginRef("ygg.segmentation.labelmap@1")).toEqual({
      id: "ygg.segmentation.labelmap",
      major: 1,
    });
    for (const bad of ["ygg@1", "ygg.volume", "ygg.volume@0", "ygg.volume@1.0", "Ygg.volume@1"]) {
      expect(parsePluginRef(bad)).toBeUndefined();
    }
  });

  it("use the major of the plugin version", () => {
    expect(pluginRef({ id: "ygg.volume", version: "3.1.4-rc.1" })).toBe("ygg.volume@3");
    expect(() => pluginRef({ id: "ygg.volume", version: "v3" })).toThrow("not semver");
  });
});

describe("PluginRegistry", () => {
  it("resolves id@major refs", () => {
    const scope = modality();
    const note = type();
    const registry = new PluginRegistry().registerModality(scope).registerAnnotationType(note);
    expect(registry.modality("org.example.scope@1")).toBe(scope);
    expect(registry.annotationType("org.example.note@2")).toBe(note);
    expect(registry.modality("org.example.scope@2")).toBeUndefined();
    expect(registry.annotationType("org.example.note")).toBeUndefined();
    expect(registry.modalities()).toEqual([scope]);
    expect(registry.annotationTypes()).toEqual([note]);
  });

  it("keeps majors apart and refuses a second plugin for one ref", () => {
    const registry = new PluginRegistry()
      .registerAnnotationType(type("org.example.note", "1.0.0"))
      .registerAnnotationType(type("org.example.note", "2.0.0"));
    expect(registry.annotationType("org.example.note@1")?.version).toBe("1.0.0");
    expect(() => registry.registerAnnotationType(type("org.example.note", "2.3.0"))).toThrow(
      "org.example.note@2 is already registered",
    );
  });

  it("checks modality descriptors against the contract", () => {
    const bad = modality();
    const broken = { ...bad, descriptor: { ...bad.descriptor, category: "astrology" } };
    expect(() => new PluginRegistry().registerModality(broken as ModalityPlugin)).toThrow(
      "invalid modality descriptor",
    );
  });

  it("requires a de-identification catalog matching the descriptor", () => {
    const strip = { id: "strip", name: "Strip", description: "Removes metadata." };
    for (const deid of [
      { profiles: [strip], options: [] },
      { profiles: [strip, strip], options: [{ ...strip, id: "keep-dates", default: true }] },
      {
        profiles: [strip],
        options: [
          { ...strip, id: "keep-dates", default: true },
          { ...strip, id: "x", default: false },
        ],
      },
    ]) {
      expect(() => new PluginRegistry().registerModality(modality("1.0.0", deid))).toThrow(
        "de-identification catalog",
      );
    }
  });

  it("checks annotation type IDs, versions and levels", () => {
    const registry = new PluginRegistry();
    expect(() => registry.registerAnnotationType(type("note"))).toThrow(
      "invalid annotation type ID",
    );
    expect(() => registry.registerAnnotationType(type("org.example.note", "2"))).toThrow(
      "not semver",
    );
    expect(() => registry.registerAnnotationType({ ...type(), levels: [] })).toThrow(
      "no task levels",
    );
  });
});
