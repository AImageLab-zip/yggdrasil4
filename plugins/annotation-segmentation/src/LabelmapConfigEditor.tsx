import { LabelsEditor } from "@yggdrasil/annotation-geometry";
import type { ConfigEditorProps } from "@yggdrasil/plugin-api";
import type { SegmentationLabelmapConfig } from "@yggdrasil/specs";
import { Checkbox } from "@yggdrasil/ui";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  overlap: { id: "labelmapConfig.overlap", defaultMessage: "Overlapping classes" },
  overlapHelp: {
    id: "labelmapConfig.overlapHelp",
    defaultMessage: "A voxel holds one class per task: put classes that overlap in separate tasks.",
  },
  paintOver: {
    id: "labelmapConfig.paintOver",
    defaultMessage: "Paint over other classes by default",
  },
  paintOverHelp: {
    id: "labelmapConfig.paintOverHelp",
    defaultMessage:
      "On: the brush, fills, region grow, interpolation and AI results replace other classes. Off: they fill only empty voxels.",
  },
  paintOverLocked: {
    id: "labelmapConfig.paintOverLocked",
    defaultMessage: "Readers cannot change it",
  },
});

/**
 * A labelmap task's config editor: its labels, each with whether a reader's mask needs it for the
 * task to be done (`requiredLabels`, written only when not every label is needed), and how writes
 * treat other classes (`paintOver` and `paintOverLocked`, written only when on).
 */
export function LabelmapConfigEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<SegmentationLabelmapConfig>) {
  const intl = useIntl();
  // The generated types are tuples of the schema's `minItems`; the host validates the config.
  const change = (next: Record<string, unknown>) =>
    onChange(next as unknown as SegmentationLabelmapConfig);
  const setFlag = (key: "paintOver" | "paintOverLocked", on: boolean) => {
    const { [key]: _, ...rest } = value;
    change({ ...rest, ...(on && { [key]: true }) });
  };
  return (
    <div className="flex flex-col gap-4">
      <LabelsEditor
        labels={value.labels}
        required={{ ids: value.requiredLabels }}
        onChange={(labels, required) => {
          const { requiredLabels: _, ...rest } = value;
          change({
            ...rest,
            labels,
            ...(required !== undefined && { requiredLabels: required }),
          });
        }}
        text={text}
      />
      <fieldset className="flex flex-col gap-2" data-guide="labelmap-overlap">
        <legend className="mb-1 text-sm font-medium">{intl.formatMessage(messages.overlap)}</legend>
        <p className="text-sm text-fg-muted">{intl.formatMessage(messages.overlapHelp)}</p>
        <Checkbox isSelected={value.paintOver === true} onChange={(on) => setFlag("paintOver", on)}>
          {intl.formatMessage(messages.paintOver)}
        </Checkbox>
        <p className="text-sm text-fg-muted">{intl.formatMessage(messages.paintOverHelp)}</p>
        <Checkbox
          isSelected={value.paintOverLocked === true}
          onChange={(on) => setFlag("paintOverLocked", on)}
        >
          {intl.formatMessage(messages.paintOverLocked)}
        </Checkbox>
      </fieldset>
    </div>
  );
}
