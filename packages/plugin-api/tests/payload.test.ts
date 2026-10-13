import type { GeometryBoxBody, GeometryBoxConfig, Polygon3D } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  type AnnotationTypePlugin,
  geometryProblems,
  specsSchema,
  validatePayload,
} from "../src/index.ts";

/** A box type with a label check, as `plugins/annotation-geometry` defines it. */
const box: AnnotationTypePlugin<GeometryBoxBody, GeometryBoxConfig> = {
  id: "ygg.geometry.box",
  version: "1.0.0",
  name: "Box",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.box:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.box:config:1"),
  levels: ["series", "asset"],
  selector: { required: true, geometry: "Box" },
  validate: (body, config) =>
    config.labels.some((label) => label.id === body.label)
      ? []
      : [{ pointer: "/label", code: "unknown-label" }],
  aggregation: "none",
};
const config = { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] };
const boxSelector = { space: "pixel", geometry: { type: "Box", min: [1, 2], max: [3, 4] } };

const codes = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

describe("validatePayload", () => {
  it("accepts a well-formed payload and returns it typed", () => {
    const payload = { body: { label: "lesion" }, selector: boxSelector };
    const result = validatePayload(box, payload, config);
    expect(result).toEqual({ ok: true, value: payload });
  });

  it("reports payload schema errors with pointers", () => {
    expect(codes(validatePayload(box, { body: {}, extra: 1 }, config))).toEqual([["", "schema"]]);
    expect(codes(validatePayload(box, { selector: boxSelector }, config))).toEqual([
      ["", "schema"],
    ]);
  });

  it("checks the body schema, then the type's config checks (rule 1)", () => {
    expect(
      codes(validatePayload(box, { body: { label: 3 }, selector: boxSelector }, config)),
    ).toEqual([["/body/label", "schema"]]);
    expect(
      codes(validatePayload(box, { body: { label: "tumour" }, selector: boxSelector }, config)),
    ).toEqual([["/body/label", "unknown-label"]]);
  });

  it("checks the selector the type allows (rule 2)", () => {
    const body = { label: "lesion" };
    expect(codes(validatePayload(box, { body }, config))).toEqual([["", "selector-required"]]);
    expect(codes(validatePayload(box, { body, selector: { space: "pixel" } }, config))).toEqual([
      ["/selector", "selector-geometry"],
    ]);
    const point = { space: "pixel", geometry: { type: "Point", coordinates: [1, 2] } };
    expect(codes(validatePayload(box, { body, selector: point }, config))).toEqual([
      ["/selector/geometry/type", "selector-geometry"],
    ]);

    const whole = { ...box, selector: { required: true, spaces: ["voxel", "pixel"] as const } };
    expect(
      codes(validatePayload(whole, { body, selector: { space: "pixel", frame: 2 } }, config)),
    ).toEqual([]);
    expect(codes(validatePayload(whole, { body, selector: boxSelector }, config))).toEqual([
      ["/selector/geometry/type", "selector-geometry"],
    ]);
    const lps = {
      space: "patient-LPS",
      frameOfReference: "series",
      geometry: { type: "Point", coordinates: [1, 2, 3] },
    };
    expect(codes(validatePayload(whole, { body, selector: lps }, config))).toEqual([
      ["/selector/space", "selector-space"],
      ["/selector/geometry/type", "selector-geometry"],
    ]);

    const optional = { ...box, selector: { required: false } };
    expect(codes(validatePayload(optional, { body }, config))).toEqual([]);
  });

  it("checks geometry (rule 3)", () => {
    const body = { label: "lesion" };
    const inverted = { space: "pixel", geometry: { type: "Box", min: [5, 2], max: [3, 4] } };
    expect(codes(validatePayload(box, { body, selector: inverted }, config))).toEqual([
      ["/selector/geometry/max/0", "box-inverted"],
    ]);
  });

  it("throws on an invalid task config", () => {
    expect(() => validatePayload(box, { body: { label: "lesion" } }, { labels: [] })).toThrow(
      "invalid ygg.geometry.box task config",
    );
  });
});

describe("geometryProblems", () => {
  const polygon = (...rings: number[][][]) =>
    ({ type: "Polygon", coordinates: rings }) as Polygon3D;
  const triangle2d = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 0],
  ];
  // An oblique plane through x + y + z = 10.
  const oblique = [
    [10, 0, 0],
    [0, 10, 0],
    [0, 0, 10],
    [10, 0, 0],
  ];
  const slice = (z: number) => [
    [0, 0, z],
    [9, 0, z],
    [0, 9, z],
    [0, 0, z],
  ];

  it("accepts closed rings and planar polygons", () => {
    expect(geometryProblems(polygon(triangle2d))).toEqual([]);
    const hole = [
      [4, 3, 3],
      [3, 4, 3],
      [3, 3, 4],
      [4, 3, 3],
    ];
    expect(geometryProblems(polygon(oblique, hole))).toEqual([]);
    // Rounding noise far below the tolerance.
    const noisy = oblique.map((point, i) =>
      point.map((v, axis) => (axis === i % 3 ? v + 1e-9 : v)),
    );
    expect(geometryProblems(polygon(noisy))).toEqual([]);
    // Collinear points are degenerate but planar.
    const line = [
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
      [0, 0, 0],
    ];
    expect(geometryProblems(polygon(line))).toEqual([]);
  });

  it("rejects open rings", () => {
    const open = [...triangle2d.slice(0, 3), [1, 1]];
    expect(geometryProblems(polygon(triangle2d, open), "/g")).toEqual([
      { pointer: "/g/coordinates/1", code: "ring-open" },
    ]);
  });

  it("rejects non-planar polygons, including rings in different planes", () => {
    const bent = [
      [0, 0, 0],
      [10, 0, 0],
      [10, 10, 1],
      [0, 10, 0],
      [0, 0, 0],
    ];
    const notPlanar = [{ pointer: "/coordinates", code: "polygon-not-planar" }];
    expect(geometryProblems(polygon(bent))).toEqual(notPlanar);
    expect(geometryProblems(polygon(slice(0), slice(2)))).toEqual(notPlanar);
  });

  it("rejects inverted boxes", () => {
    expect(geometryProblems({ type: "Box", min: [0, 5, 1], max: [1, 4, 1] })).toEqual([
      { pointer: "/max/1", code: "box-inverted" },
    ]);
    expect(geometryProblems({ type: "Box", min: [0, 4, 1], max: [0, 4, 1] })).toEqual([]);
    expect(geometryProblems({ type: "Point", coordinates: [1, 2, 3] })).toEqual([]);
  });

  it("wants a mesh's vertex sets ascending without repeats (WP-90)", () => {
    expect(geometryProblems({ type: "VertexSet", indices: [0, 4, 9] })).toEqual([]);
    expect(geometryProblems({ type: "VertexSet", indices: [0, 9, 4] })).toEqual([
      { pointer: "/indices/2", code: "indices-unordered" },
    ]);
    expect(geometryProblems({ type: "VertexSet", indices: [3, 3] })).toEqual([
      { pointer: "/indices/1", code: "indices-unordered" },
    ]);
  });
});
