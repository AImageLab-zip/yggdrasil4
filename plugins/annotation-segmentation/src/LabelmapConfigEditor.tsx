import { LabelsEditor } from "@yggdrasil/annotation-geometry";
import type { ConfigEditorProps } from "@yggdrasil/plugin-api";
import type { SegmentationLabelmapConfig } from "@yggdrasil/specs";

/**
 * A labelmap task's config editor: its labels, each with whether a reader's mask needs it for the
 * task to be done (`requiredLabels`, written only when not every label is needed).
 */
export function LabelmapConfigEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<SegmentationLabelmapConfig>) {
  return (
    <LabelsEditor
      labels={value.labels}
      required={{ ids: value.requiredLabels }}
      onChange={(labels, required) => {
        const { requiredLabels: _, ...rest } = value;
        // The generated types are tuples of the schema's `minItems`; the host validates the config.
        onChange({
          ...rest,
          labels,
          ...(required !== undefined && { requiredLabels: required }),
        } as unknown as SegmentationLabelmapConfig);
      }}
      text={text}
    />
  );
}
