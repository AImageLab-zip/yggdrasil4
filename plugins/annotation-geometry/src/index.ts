import { type AnnotationTypePlugin, specsSchema } from "@yggdrasil/plugin-api";
import type {
  GeometryBoxBody,
  GeometryBoxConfig,
  GeometryPointBody,
  GeometryPointConfig,
  GeometryPolygonBody,
  GeometryPolygonConfig,
} from "@yggdrasil/specs";
import { LabelsConfigEditor } from "./LabelsEditor.tsx";

export { LabelsConfigEditor, LabelsEditor, type LabelsEditorProps } from "./LabelsEditor.tsx";

/** What the three types share: a labelled shape on a series or an asset (tools come in WP-27). */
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
} as const;

/** `ygg.geometry.point@1`: labelled points or landmarks. */
export const point: AnnotationTypePlugin<GeometryPointBody, GeometryPointConfig> = {
  ...labelled,
  id: "ygg.geometry.point",
  name: "Point",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.point:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.point:config:1"),
  selector: { required: true, geometry: "Point" },
};

/** `ygg.geometry.box@1`: labelled axis-aligned boxes. */
export const box: AnnotationTypePlugin<GeometryBoxBody, GeometryBoxConfig> = {
  ...labelled,
  id: "ygg.geometry.box",
  name: "Box",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.box:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.box:config:1"),
  selector: { required: true, geometry: "Box" },
};

/** `ygg.geometry.polygon@1`: labelled polygons. */
export const polygon: AnnotationTypePlugin<GeometryPolygonBody, GeometryPolygonConfig> = {
  ...labelled,
  id: "ygg.geometry.polygon",
  name: "Polygon",
  body: specsSchema("urn:ygg:schema:types:ygg.geometry.polygon:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.geometry.polygon:config:1"),
  selector: { required: true, geometry: "Polygon" },
};

export const geometryTypes = [point, box, polygon] as const;
