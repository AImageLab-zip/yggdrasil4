import { PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import type {
  GeometryBoxConfig,
  GeometryPointConfig,
  GeometryPolygonConfig,
} from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  angle,
  bidirectional,
  box,
  cobb,
  ellipse,
  freehand,
  geometryTypes,
  line,
  meshRegion,
  orientedBox,
  point,
  polygon,
  polyline,
  probe,
} from "../src/index.ts";

const config = { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] };
const body = { label: "lesion" };
const problems = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

const pixel = (geometry: object) => ({ space: "pixel", geometry });
const lps = (geometry: object) => ({ space: "patient-LPS", frameOfReference: "series", geometry });

it("registers the thirteen geometry types at the series and asset levels", () => {
  const registry = new PluginRegistry();
  for (const type of geometryTypes) registry.registerAnnotationType(type);
  const ids = [
    "point",
    "box",
    "polygon",
    "line",
    "polyline",
    "angle",
    "cobb",
    "bidirectional",
    "ellipse",
    "freehand",
    "probe",
    "oriented-box",
    "mesh-region",
  ];
  expect(registry.annotationTypes().map((t) => [t.id, t.levels])).toEqual(
    ids.map((id) => [`ygg.geometry.${id}`, ["series", "asset"]]),
  );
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

describe("measurement types", () => {
  const measured = {
    label: "lesion",
    measurements: { scale: "pixels", length: { value: 30, unit: "px" } },
  };
  const segment = pixel({
    type: "LineString",
    coordinates: [
      [0, 0],
      [30, 0],
    ],
  });

  it("keep measurements in their body and check how many positions they take", () => {
    expect(problems(validatePayload(line, { body: measured, selector: segment }, config))).toEqual(
      [],
    );
    const three = pixel({
      type: "LineString",
      coordinates: [
        [0, 0],
        [9, 0],
        [9, 9],
      ],
    });
    expect(problems(validatePayload(line, { body, selector: three }, config))).toEqual([
      ["/selector/geometry/coordinates", "position-count"],
    ]);
    expect(problems(validatePayload(angle, { body, selector: three }, config))).toEqual([]);
    expect(problems(validatePayload(angle, { body, selector: segment }, config))).toEqual([
      ["/selector/geometry/coordinates", "position-count"],
    ]);
  });

  it("take two lines of two positions for Cobb angles and bidirectional measurements", () => {
    const two = pixel({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [9, 0],
        ],
        [
          [4, -2],
          [4, 2],
        ],
      ],
    });
    const one = pixel({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [9, 0],
        ],
      ],
    });
    for (const type of [cobb, bidirectional]) {
      expect(problems(validatePayload(type, { body, selector: two }, config))).toEqual([]);
      expect(problems(validatePayload(type, { body, selector: one }, config))).toEqual([
        ["/selector/geometry/coordinates", "line-count"],
      ]);
    }
  });

  it("refuse an ellipse or oriented box whose axes are not perpendicular", () => {
    const skew = {
      center: [5, 5],
      axes: [
        [3, 0],
        [1, 1],
      ],
    };
    expect(
      problems(
        validatePayload(ellipse, { body, selector: pixel({ type: "Ellipse", ...skew }) }, config),
      ),
    ).toEqual([["/selector/geometry/axes/1", "axes-not-perpendicular"]]);
    expect(
      problems(
        validatePayload(
          orientedBox,
          { body, selector: pixel({ type: "OrientedBox", ...skew }) },
          config,
        ),
      ),
    ).toEqual([["/selector/geometry/axes/1", "axes-not-perpendicular"]]);
  });

  it("measure probes as points with a value", () => {
    const value = {
      label: "lesion",
      measurements: { value: { value: -998, unit: "HU" as const } },
    };
    const at = pixel({ type: "Point", coordinates: [1, 2] });
    expect(problems(validatePayload(probe, { body: value, selector: at }, config))).toEqual([]);
    expect(probe.shape?.body("lesion", value.measurements)).toEqual(value);
    expect(probe.shape?.body("lesion")).toEqual({ label: "lesion" });
  });
});

describe("mesh regions", () => {
  const region = (indices: number[]) => ({
    body,
    selector: { space: "mesh", geometry: { type: "VertexSet", indices } },
  });

  it("take a mesh's vertex set, ascending, with a configured label", () => {
    expect(problems(validatePayload(meshRegion, region([1, 5, 9]), config))).toEqual([]);
    expect(problems(validatePayload(meshRegion, region([5, 1]), config))).toEqual([
      ["/selector/geometry/indices/1", "indices-unordered"],
    ]);
    expect(
      problems(
        validatePayload(
          meshRegion,
          { body, selector: pixel({ type: "Point", coordinates: [3, 4] }) },
          config,
        ),
      ),
    ).toEqual([
      ["/selector/space", "selector-space"],
      ["/selector/geometry/type", "selector-geometry"],
    ]);
    expect(meshRegion.shape?.body("lesion")).toEqual({ label: "lesion" });
  });

  it("let points be landmarks on a mesh", () => {
    const selector = { space: "mesh", geometry: { type: "Point", coordinates: [1, 2, 3] } };
    expect(problems(validatePayload(point, { body, selector }, config))).toEqual([]);
  });
});

describe("extent and comparison", () => {
  const anyConfig = config as never;
  it("measures areas and compares them by overlap", () => {
    const measured = {
      label: "lesion",
      measurements: { scale: "spacing" as const, area: { value: 12.5, unit: "mm2" as const } },
    };
    for (const type of [box, polygon, ellipse, freehand, orientedBox]) {
      expect(type.extent?.kind).toBe("area");
      expect(type.extent?.of?.(measured, anyConfig)).toEqual([
        { label: "lesion", value: 12.5, unit: "mm2" },
      ]);
      // Drawn before its client measured it: the host measures the selector.
      expect(type.extent?.of?.(body, anyConfig)).toEqual([]);
      expect(type.compare).toEqual({ measure: "overlap" });
    }
  });

  it("measures lines by their length and a bidirectional by its long axis", () => {
    const lengths = {
      label: "lesion",
      measurements: {
        length: { value: 4, unit: "px" as const },
        longAxis: { value: 9, unit: "mm" as const },
      },
    };
    expect(line.extent?.of?.(lengths, anyConfig)).toEqual([
      { label: "lesion", value: 4, unit: "px" },
    ]);
    expect(polyline.extent?.kind).toBe("length");
    expect(bidirectional.extent?.of?.(lengths, anyConfig)).toEqual([
      { label: "lesion", value: 9, unit: "mm" },
    ]);
  });

  it("compares points by distance and leaves angles out", () => {
    expect(point.compare).toEqual({ measure: "distance" });
    expect(probe.compare).toEqual({ measure: "distance" });
    expect(point.extent).toBeUndefined();
    for (const type of [angle, cobb]) {
      expect(type.extent).toBeUndefined();
      expect(type.compare).toBeUndefined();
    }
    expect(meshRegion.extent).toEqual({ kind: "count" });
    expect(meshRegion.compare).toEqual({ measure: "overlap" });
  });
});
