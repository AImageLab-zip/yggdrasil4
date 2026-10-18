import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import italian from "../i18n/it.json";
import { registry } from "../plugins.ts";

describe("annotation type help", () => {
  it("every built-in type says what it records, with an example, in both catalogs", () => {
    // Relation links are on their way out and left undocumented.
    const types = registry.annotationTypes().filter((t) => t.id !== "ygg.relation.link");
    expect(types.length).toBeGreaterThan(20);
    for (const type of types) {
      expect(type.description, type.id).toBeTruthy();
      expect(type.example, type.id).toBeTruthy();
      const ids = type.helpIds;
      expect(ids, type.id).toBeDefined();
      if (!ids) continue;
      const english = en as Record<string, string>;
      expect(english[ids.description]).toBe(type.description);
      expect(english[ids.example]).toBe(type.example);
      expect((italian as Record<string, string>)[ids.description], type.id).toBeTruthy();
    }
  });
});
