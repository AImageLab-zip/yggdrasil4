import { describe, expect, it } from "vitest";
import { apiCompatible, contributionProblems, schemaCheck } from "../src/host.ts";
import type { AnnotationTypePlugin } from "../src/index.ts";

const type = (id: string, version = "1.0.0") =>
  ({ id, version, name: id, levels: ["patient"] }) as unknown as AnnotationTypePlugin;

describe("apiCompatible", () => {
  it("takes the same major and an older or equal minor", () => {
    expect(apiCompatible("1.0.0", "1.2.3")).toBe(true);
    expect(apiCompatible("1.2.0", "1.2.3")).toBe(true);
    expect(apiCompatible("1.3.0-rc.1", "1.2.3")).toBe(false);
    expect(apiCompatible("2.0.0", "1.2.3")).toBe(false);
    expect(apiCompatible("0.9.0", "1.0.0")).toBe(false);
    expect(apiCompatible("nonsense", "1.0.0")).toBe(false);
  });
});

describe("contributionProblems", () => {
  it("wants exactly the declared refs, inside the package's namespace", () => {
    const provides = { annotationTypes: ["org.example.rating@1"] };
    expect(
      contributionProblems("org.example.rating", provides, {
        annotationTypes: [type("org.example.rating")],
      }),
    ).toEqual([]);
    expect(
      contributionProblems("org.example.rating", provides, {
        annotationTypes: [type("org.example.rating", "2.0.0"), type("org.other.type")],
      }),
    ).toEqual([
      "annotation type org.example.rating@2 is not in provides",
      "annotation type org.other.type@1 is not in provides",
      "annotation type org.other.type@1 is outside the package's namespace org.example.rating",
      "annotation type org.example.rating@1 is declared but not provided",
    ]);
  });
});

describe("schemaCheck", () => {
  it("turns problems into validation errors", () => {
    const check = schemaCheck<{ stars: number }>("urn:example:body:1", (data) =>
      typeof data === "object" && data !== null && "stars" in data
        ? []
        : [{ pointer: "/stars", code: "required", detail: "stars is missing" }],
    );
    expect(check.validate({ stars: 3 })).toEqual({ ok: true, value: { stars: 3 } });
    const refused = check.validate({});
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.errors[0]).toMatchObject({
        instancePath: "/stars",
        keyword: "required",
        message: "stars is missing",
      });
    }
  });
});
