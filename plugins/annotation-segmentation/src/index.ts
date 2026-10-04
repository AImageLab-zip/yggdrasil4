import { LabelsConfigEditor } from "@yggdrasil/annotation-geometry";
import { type AnnotationTypePlugin, type PayloadProblem, specsSchema } from "@yggdrasil/plugin-api";
import type { SegmentationLabelmapBody, SegmentationLabelmapConfig } from "@yggdrasil/specs";

/**
 * `ygg.segmentation.labelmap@1`: a multi-label mask in a derived NIfTI asset. The selector names
 * the whole volume (`voxel`) or the whole 2D frame (`pixel`); WP-28 adds the tools.
 */
export const labelmap: AnnotationTypePlugin<SegmentationLabelmapBody, SegmentationLabelmapConfig> =
  {
    id: "ygg.segmentation.labelmap",
    version: "1.0.0",
    name: "Labelmap",
    body: specsSchema("urn:ygg:schema:types:ygg.segmentation.labelmap:body:1"),
    config: specsSchema("urn:ygg:schema:types:ygg.segmentation.labelmap:config:1"),
    levels: ["series", "asset"],
    selector: { required: true, spaces: ["voxel", "pixel"] },
    validate: (body, config) => {
      const problems: PayloadProblem[] = [];
      const values = new Set<number>();
      const labels = new Set<string>();
      body.segments.forEach(({ value, label }, index) => {
        if (values.has(value))
          problems.push({ pointer: `/segments/${index}/value`, code: "duplicate-value" });
        if (labels.has(label))
          problems.push({ pointer: `/segments/${index}/label`, code: "duplicate-label" });
        if (!config.labels.some((known) => known.id === label)) {
          problems.push({ pointer: `/segments/${index}/label`, code: "unknown-label" });
        }
        values.add(value);
        labels.add(label);
      });
      return problems;
    },
    references: {
      defined: (config) => config.labels.map((label) => label.id),
      used: (body) => body.segments.map((segment) => segment.label),
    },
    aggregation: "staple",
    configEditor: LabelsConfigEditor,
  };

export const segmentationTypes = [labelmap] as const;
