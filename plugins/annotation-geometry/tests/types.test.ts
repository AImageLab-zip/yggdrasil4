import { PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import type {
  GeometryBoxConfig,
  GeometryPointConfig,
  GeometryPolygonConfig,
} from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { box, geometryTypes, point, polygon } from "../src/index.ts";

const config = { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] };
const body = { label: "lesion" };
const problems = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

const pixel = (geometry: object) => ({ space: "pixel", geometry });
const lps = (geometry: object) => ({ space: "patient-LPS", frameOfReference: "series", geometry });

it("registers the three geometry types at the series and asset levels", () => {
  const registry = new PluginRegistry();
  for (const type of geometryTypes) registry.registerAnnotationType(type);
  expect(registry.annotationTypes().map((t) => [t.id, t.levels])).toEqual([
    ["ygg.geometry.point", ["series", "asset"]],
    ["ygg.geometry.box", ["series", "asset"]],
    ["ygg.geometry.polygon", ["series", "asset"]],
  ]);
});

describe("geometry types", () => {
  it("need a configured label", () => {
    const selector = pixel({ type: "Point", coordinates: [3, 4] });
    expect(problems(validatePayload(point, { body, selector }, config))).toEqual([]);
    expect(problems(validatePayload(point, { body: { label: "cyst" }, selector }, config))).toEqual(
      [["/body/label", "unknown-label"]],
    );
  });

  it("need a selector with their own geometry, in any space", () => {
    expect(problems(validatePayload(point, { body }, config))).toEqual([["", "selector-required"]]);
    const cube = lps({ type: "Box", min: [0, 0, 0], max: [1, 2, 3] });
    expect(problems(validatePayload(box, { body, selector: cube }, config))).toEqual([]);
    expect(problems(validatePayload(polygon, { body, selector: cube }, config))).toEqual([
      ["/selector/geometry/type", "selector-geometry"],
    ]);
  });

  it("need well-formed geometry", () => {
    const tilted = lps({
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 0],
          [9, 0, 0],
          [9, 9, 2],
          [0, 9, 0],
          [0, 0, 0],
        ],
      ],
    });
    expect(problems(validatePayload(polygon, { body, selector: tilted }, config))).toEqual([
      ["/selector/geometry/coordinates", "polygon-not-planar"],
    ]);
  });
});

it("names the label IDs that bodies use (manifest rule 6)", () => {
  const labels = config as GeometryPointConfig & GeometryBoxConfig & GeometryPolygonConfig;
  for (const refs of [point.references, box.references, polygon.references]) {
    expect(refs?.defined(labels)).toEqual(["lesion"]);
    expect(refs?.used(body)).toEqual(["lesion"]);
  }
});
