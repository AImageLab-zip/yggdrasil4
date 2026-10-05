import { type AnnotationTypePlugin, itemGuidelines, specsSchema } from "@yggdrasil/plugin-api";
import type {
  GeometryBoxBody,
  GeometryBoxConfig,
  GeometryPointBody,
  GeometryPointConfig,
  GeometryPolygonBody,
  GeometryPolygonConfig,
  Name,
} from "@yggdrasil/specs";
import { LabelInput } from "./LabelInput.tsx";
import { LabelsConfigEditor } from "./LabelsEditor.tsx";

export { LabelInput } from "./LabelInput.tsx";
export { LabelsConfigEditor, LabelsEditor, type LabelsEditorProps } from "./LabelsEditor.tsx";

/** How a labelled shape is drawn: one label per annotation, coloured as its config says. */
const drawn = (geometry: "Point" | "Box" | "Polygon") => ({
  geometry,
  labels: (config: { labels: readonly { id: string; name: Name; color: string }[] }) =>
    config.labels.map(({ id, name, color }) => ({ id, name, color })),
  body: (label: string) => ({ label }),
  label: (body: { label: string }) => body.label,
});

/**
 * What the three types share: one labelled shape per annotation, on a series or an asset. The
 * viewers draw it from the selector; `input` shows and changes its label.
 */
const labelled = {
  version: "1.0.0",
  levels: ["series", "asset"],
  validate: (body: { label: string }, config: { labels: readonly { id: string }[] }) =>
    config.labels.some((label) => label.id === body.label)
      ? []
      : [{ pointer: "/label", code: "unknown-label" }],
  references: {
    defined: (config: { labels: readonly { id: string }[] }) => config.labels.map((l) => l.id),
    used: (body: { label: string }) => [body.label],
  },
  aggregation: "none",
  configEditor: LabelsConfigEditor,
  input: LabelInput,
} as const;

/** `ygg.geometry.point@1`: labelled points or landmarks. */
export const point: AnnotationTypePlugin<GeometryPointBody, GeometryPointConfig> = {
  ...labelled,
  id: "ygg.geometry.point",
  name: "Point",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.point:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.point:config:1"),
  selector: { required: true, geometry: "Point" },
  shape: drawn("Point"),
  guidelines: itemGuidelines("labels"),
};

/** `ygg.geometry.box@1`: labelled axis-aligned boxes. */
export const box: AnnotationTypePlugin<GeometryBoxBody, GeometryBoxConfig> = {
  ...labelled,
  id: "ygg.geometry.box",
  name: "Box",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.box:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.box:config:1"),
  selector: { required: true, geometry: "Box" },
  shape: drawn("Box"),
  guidelines: itemGuidelines("labels"),
};

/** `ygg.geometry.polygon@1`: labelled polygons. */
export const polygon: AnnotationTypePlugin<GeometryPolygonBody, GeometryPolygonConfig> = {
  ...labelled,
  id: "ygg.geometry.polygon",
  name: "Polygon",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.polygon:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.polygon:config:1"),
  selector: { required: true, geometry: "Polygon" },
  shape: drawn("Polygon"),
  guidelines: itemGuidelines("labels"),
};

export const geometryTypes = [point, box, polygon] as const;
