import type { ConfigEditorProps } from "@yggdrasil/plugin-api";
import type { ValueNumberConfig, ValueTextConfig } from "@yggdrasil/specs";
import { Checkbox, NumberField, TextField } from "@yggdrasil/ui";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { TEXT_MAX } from "./inputs.tsx";

const messages = defineMessages({
  unit: { id: "values.unit", defaultMessage: "Unit" },
  unitHelp: {
    id: "values.unitHelp",
    defaultMessage: "UCUM code, for example mm, mL, kg or a (years). Empty for none.",
  },
  minimum: { id: "values.minimum", defaultMessage: "Minimum" },
  maximum: { id: "values.maximum", defaultMessage: "Maximum" },
  noBound: { id: "values.noBound", defaultMessage: "Empty for none." },
  integer: { id: "values.wholeNumbersOnly", defaultMessage: "Whole numbers only" },
  multiline: { id: "values.multiline", defaultMessage: "Several lines" },
  maxLength: { id: "values.maxLengthLabel", defaultMessage: "Maximum length" },
});

const maxLengthHelp = defineMessage<{ max: number }>({
  id: "values.maxLengthHelp",
  defaultMessage: "Characters. Empty for {max, number}.",
});

/**
 * `config` with `key` set, or removed when `value` is empty (`undefined`, `NaN`, `""` or
 * `false`), so a config holds only what the admin chose, as the templates do.
 */
function withOptional<C extends object, K extends keyof C>(config: C, key: K, value: C[K]): C {
  const { [key]: _, ...rest } = config;
  const empty = value === undefined || value === "" || value === false || Number.isNaN(value);
  return (empty ? rest : { ...rest, [key]: value }) as C;
}

export function NumberEditor({ value, onChange }: ConfigEditorProps<ValueNumberConfig>) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-3">
      <TextField
        label={intl.formatMessage(messages.unit)}
        description={intl.formatMessage(messages.unitHelp)}
        value={value.unit ?? ""}
        onChange={(unit) => onChange(withOptional(value, "unit", unit))}
        maxLength={32}
        mono
        className="w-64"
      />
      <div className="flex flex-wrap gap-3">
        <NumberField
          label={intl.formatMessage(messages.minimum)}
          description={intl.formatMessage(messages.noBound)}
          value={value.minimum ?? Number.NaN}
          onChange={(n) => onChange(withOptional(value, "minimum", n))}
          maxValue={value.maximum}
          formatOptions={{ maximumFractionDigits: 10, useGrouping: false }}
          className="w-40"
        />
        <NumberField
          label={intl.formatMessage(messages.maximum)}
          description={intl.formatMessage(messages.noBound)}
          value={value.maximum ?? Number.NaN}
          onChange={(n) => onChange(withOptional(value, "maximum", n))}
          minValue={value.minimum}
          formatOptions={{ maximumFractionDigits: 10, useGrouping: false }}
          className="w-40"
        />
      </div>
      <Checkbox
        isSelected={value.integer ?? false}
        onChange={(integer) => onChange(withOptional(value, "integer", integer))}
      >
        {intl.formatMessage(messages.integer)}
      </Checkbox>
    </div>
  );
}

export function TextEditor({ value, onChange }: ConfigEditorProps<ValueTextConfig>) {
  const intl = useIntl();
  return (
    <div className="flex flex-col gap-3">
      <Checkbox
        isSelected={value.multiline ?? false}
        onChange={(multiline) => onChange(withOptional(value, "multiline", multiline))}
      >
        {intl.formatMessage(messages.multiline)}
      </Checkbox>
      <NumberField
        label={intl.formatMessage(messages.maxLength)}
        description={intl.formatMessage(maxLengthHelp, { max: TEXT_MAX })}
        value={value.maxLength ?? Number.NaN}
        onChange={(n) => onChange(withOptional(value, "maxLength", n))}
        minValue={1}
        maxValue={TEXT_MAX}
        formatOptions={{ maximumFractionDigits: 0, useGrouping: false }}
        className="w-40"
      />
    </div>
  );
}
