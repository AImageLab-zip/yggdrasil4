import { classificationTypes } from "@yggdrasil/annotation-classification";
import { geometryTypes } from "@yggdrasil/annotation-geometry";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task } from "@yggdrasil/specs";
import { expect, it } from "vitest";
import { regionFields, regionParents, slotAnswers } from "./regions.ts";
import type { SlotState } from "./session.ts";
import { shapeKey, slotKey } from "./session.ts";

const registry = new PluginRegistry();
for (const type of [...classificationTypes, ...geometryTypes])
  registry.registerAnnotationType(type);

const options = {
  options: [
    { id: "yes", name: "Yes" },
    { id: "no", name: "No" },
  ],
};
const tasks: Task[] = [
  {
    id: "contrast",
    name: "Contrast",
    type: "ygg.classification.single@1",
    level: "asset",
    modality: "ct",
    config: options,
  },
  {
    id: "lesions",
    name: "Lesions",
    type: "ygg.geometry.box@1",
    level: "asset",
    modality: "ct",
    config: { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] },
  },
  {
    id: "enhancing",
    name: "Enhancing",
    type: "ygg.classification.single@1",
    level: "region",
    regionOf: "lesions",
    required: true,
    config: options,
    showIf: { op: "eq", ref: "contrast", value: "yes" },
  } as Task,
];

const state = (info: SlotState["info"], value: unknown, id: string): SlotState => ({
  info,
  id,
  value,
  server: null,
  dirty: false,
  local: false,
  saving: false,
});

it("reads an asset-level condition on the shape's own image, not the panel's (WP-106)", () => {
  const withContrast = "img-1";
  const without = "img-2";
  const box = {
    taskId: "lesions",
    taskRef: "lesions@1",
    type: "ygg.geometry.box@1",
    target: { kind: "asset" as const, id: withContrast },
    shape: "b1",
  };
  const contrast = (image: string) => ({
    taskId: "contrast",
    taskRef: "contrast@1",
    type: "ygg.classification.single@1",
    target: { kind: "asset" as const, id: image },
  });
  const slots = new Map<string, SlotState>([
    [shapeKey("lesions", withContrast, "b1"), state(box, { body: { label: "lesion" } }, "b1")],
    [slotKey("contrast", withContrast), state(contrast(withContrast), { choice: "yes" }, "c1")],
    [slotKey("contrast", without), state(contrast(without), { choice: "no" }, "c2")],
  ]);
  const [parent] = regionParents(slots);
  expect(parent).toMatchObject({ id: "b1", targetKind: "asset", targetId: withContrast });
  const manifest = { manifestVersion: 1, modalities: [], tasks } as never;
  // The panel shows the other image (no contrast): the box's own image decides.
  const context = {
    items: tasks,
    path: { patient: "p", study: "s", series: "se", asset: without },
    answer: slotAnswers(manifest, registry, slots),
  };
  const region = tasks.filter((task) => task.level === "region");
  const [field] = regionFields(region, slots, parent as never, registry, context);
  expect(field).toMatchObject({ visible: true, required: true });
  // On the image without contrast, the region task hides.
  const elsewhere = { ...(parent as object), targetId: without } as never;
  expect(regionFields(region, slots, elsewhere, registry, context)[0]?.visible).toBe(false);
});
