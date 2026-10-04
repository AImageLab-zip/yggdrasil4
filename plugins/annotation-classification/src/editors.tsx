import type { ConfigEditorProps } from "@yggdrasil/plugin-api";
import type {
  ClassificationMultiConfig,
  ClassificationOrdinalConfig,
  ClassificationSingleConfig,
} from "@yggdrasil/specs";
import { NumberField } from "@yggdrasil/ui";
import { defineMessages, useIntl } from "react-intl";
import { OptionsEditor } from "./OptionsEditor.tsx";

const messages = defineMessages({
  options: { id: "classification.options", defaultMessage: "Options" },
  levels: { id: "classification.levels", defaultMessage: "Levels, lowest first" },
  minSelected: { id: "classification.minSelected", defaultMessage: "Minimum selected" },
  maxSelected: { id: "classification.maxSelected", defaultMessage: "Maximum selected" },
  noLimit: { id: "classification.noLimit", defaultMessage: "Empty for no limit." },
});

// The generated types are tuples of the schemas' `minItems`. An edited list may be shorter until
// the user finishes; the host validates the config, so the casts below only defer that check.

export function SingleChoiceEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<ClassificationSingleConfig>) {
  const intl = useIntl();
  return (
    <OptionsEditor
      label={intl.formatMessage(messages.options)}
      options={value.options}
      min={2}
      onChange={(options) =>
        onChange({ ...value, options: options as ClassificationSingleConfig["options"] })
      }
      text={text}
    />
  );
}

export function MultipleChoiceEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<ClassificationMultiConfig>) {
  const intl = useIntl();
  const count = value.options.length;
  /** Sets or (with an empty field, NaN) removes an optional bound. */
  const bound = (key: "minSelected" | "maxSelected", n: number) => {
    const { [key]: _, ...rest } = value;
    onChange(Number.isNaN(n) ? rest : { ...rest, [key]: n });
  };
  return (
    <div className="flex flex-col gap-3">
      <OptionsEditor
        label={intl.formatMessage(messages.options)}
        options={value.options}
        min={1}
        onChange={(options) =>
          onChange({ ...value, options: options as ClassificationMultiConfig["options"] })
        }
        text={text}
      />
      <div className="flex flex-wrap gap-3">
        <NumberField
          label={intl.formatMessage(messages.minSelected)}
          value={value.minSelected ?? Number.NaN}
          onChange={(n) => bound("minSelected", n)}
          minValue={0}
          maxValue={value.maxSelected ?? count}
          step={1}
          className="w-40"
        />
        <NumberField
          label={intl.formatMessage(messages.maxSelected)}
          description={intl.formatMessage(messages.noLimit)}
          value={value.maxSelected ?? Number.NaN}
          onChange={(n) => bound("maxSelected", n)}
          minValue={Math.max(1, value.minSelected ?? 0)}
          maxValue={count}
          step={1}
          className="w-40"
        />
      </div>
    </div>
  );
}

export function OrdinalScaleEditor({
  value,
  onChange,
  text,
}: ConfigEditorProps<ClassificationOrdinalConfig>) {
  const intl = useIntl();
  return (
    <OptionsEditor
      label={intl.formatMessage(messages.levels)}
      options={value.scale}
      min={2}
      onChange={(scale) =>
        onChange({ ...value, scale: scale as ClassificationOrdinalConfig["scale"] })
      }
      text={text}
    />
  );
}
