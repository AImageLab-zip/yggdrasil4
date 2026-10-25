import { PluginRegistry, validatePayload } from "@yggdrasil/plugin-api";
import type { SegmentationLabelmapBody, SegmentationLabelmapConfig } from "@yggdrasil/specs";
import { expect, it } from "vitest";
import { labelmap } from "../src/index.ts";

const config = {
  labels: [
    { id: "core", name: "Core", color: "#E5484D" },
    { id: "edema", name: "Edema", color: "#FFB224" },
  ],
};
const mask = { asset: "0192f0c5-1a2b-7c3d-8e4f-5a6b7c8d9e0f", encoding: "nifti+gzip" };
const volume = { space: "voxel", frameOfReference: "series" };
const problems = (result: ReturnType<typeof validatePayload>) =>
  result.ok ? [] : result.problems.map((p) => [p.pointer, p.code]);

it("registers as ygg.segmentation.labelmap@1", () => {
  expect(
    new PluginRegistry()
      .registerAnnotationType(labelmap)
      .annotationType("ygg.segmentation.labelmap@1"),
  ).toBe(labelmap);
});

it("needs unique, configured segments", () => {
  const segments = [
    { value: 1, label: "core" },
    { value: 2, label: "edema" },
  ];
  expect(
    problems(validatePayload(labelmap, { body: { mask, segments }, selector: volume }, config)),
  ).toEqual([]);
  expect(
    problems(validatePayload(labelmap, { body: { mask, segments: [] }, selector: volume }, config)),
  ).toEqual([]);
  const bad = [...segments, { value: 2, label: "core" }, { value: 3, label: "necrosis" }];
  expect(
    problems(
      validatePayload(labelmap, { body: { mask, segments: bad }, selector: volume }, config),
    ),
  ).toEqual([
    ["/body/segments/2/value", "duplicate-value"],
    ["/body/segments/2/label", "duplicate-label"],
    ["/body/segments/3/label", "unknown-label"],
  ]);
});

it("needs a whole-volume or whole-frame selector", () => {
  const body = { mask, segments: [] };
  expect(
    problems(validatePayload(labelmap, { body, selector: { space: "pixel" } }, config)),
  ).toEqual([]);
  expect(problems(validatePayload(labelmap, { body }, config))).toEqual([
    ["", "selector-required"],
  ]);
  const lps = {
    space: "patient-LPS",
    frameOfReference: "series",
    geometry: { type: "Point", coordinates: [1, 2, 3] },
  };
  expect(problems(validatePayload(labelmap, { body, selector: lps }, config))).toEqual([
    ["/selector/space", "selector-space"],
    ["/selector/geometry/type", "selector-geometry"],
  ]);
});

it("names the label IDs that bodies use (manifest rule 6)", () => {
  expect(labelmap.references?.defined(config as SegmentationLabelmapConfig)).toEqual([
    "core",
    "edema",
  ]);
  const segments = [
    { value: 1, label: "edema" },
    { value: 2, label: "core" },
  ];
  const masked = { mask: mask as SegmentationLabelmapBody["mask"] };
  expect(labelmap.references?.used({ ...masked, segments })).toEqual(["edema", "core"]);
  expect(labelmap.references?.used({ ...masked, segments: [] })).toEqual([]);
  // Labels renamed; merging two segments onto one label leaves both (then invalid).
  const renamed = labelmap.references?.rename(
    { ...masked, segments },
    new Map([["edema", "oedema"]]),
  );
  expect(renamed?.segments).toEqual([
    { value: 1, label: "oedema" },
    { value: 2, label: "core" },
  ]);
  expect(renamed?.mask).toEqual(masked.mask);
});

it("names its mask and segments", () => {
  const tool = labelmap.labelmap;
  if (!tool) throw new Error("no labelmap tool");
  const body = tool.body(mask.asset, [{ value: 2, label: "edema" }]);
  expect(body).toEqual({ mask, segments: [{ value: 2, label: "edema" }] });
  expect(tool.mask(body)).toBe(mask.asset);
  expect(tool.segments(body)).toEqual([{ value: 2, label: "edema" }]);
  expect(tool.labels(config as SegmentationLabelmapConfig).map(({ id }) => id)).toEqual([
    "core",
    "edema",
  ]);
  expect(labelmap.assets?.(body)).toEqual([mask.asset]);
  expect(validatePayload(labelmap, { body, selector: volume }, config).ok).toBe(true);
});

it("leaves a mask's volume and overlap to the host", () => {
  expect(labelmap.extent).toEqual({ kind: "volume" });
  expect(labelmap.compare).toEqual({ measure: "overlap" });
});
