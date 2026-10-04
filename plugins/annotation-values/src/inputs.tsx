import type { InputProps } from "@yggdrasil/plugin-api";
import type {
  ValueNumberBody,
  ValueNumberConfig,
  ValueTextBody,
  ValueTextConfig,
} from "@yggdrasil/specs";
import { NumberField, TextArea, TextField } from "@yggdrasil/ui";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";

/** The body schema's limit on free text. */
export const TEXT_MAX = 20000;

const messages = defineMessages({
  integer: { id: "values.integer", defaultMessage: "Whole numbers." },
});

const boundMessages = {
  between: defineMessage<{ min: number; max: number }>({
    id: "values.between",
    defaultMessage: "From {min, number} to {max, number}.",
  }),
  atLeast: defineMessage<{ min: number }>({
    id: "values.atLeast",
    defaultMessage: "At least {min, number}.",
  }),
  atMost: defineMessage<{ max: number }>({
    id: "values.atMost",
    defaultMessage: "At most {max, number}.",
  }),
  maxLength: defineMessage<{ max: number }>({
    id: "values.maxLength",
    defaultMessage: "Up to {max, number} characters.",
  }),
};

/** React Aria field props: the field's state, with validation and its message left to the host. */
function fieldProps<B, C>({ label, required, disabled, errorMessage }: InputProps<B, C>) {
  return {
    label,
    isRequired: required,
    isDisabled: disabled,
    isInvalid: errorMessage !== undefined,
    errorMessage,
    validationBehavior: "aria" as const,
  };
}

function range(intl: IntlShape, { minimum: min, maximum: max, integer }: ValueNumberConfig) {
  const parts = [];
  if (min !== undefined && max !== undefined) {
    parts.push(intl.formatMessage(boundMessages.between, { min, max }));
  } else if (min !== undefined) parts.push(intl.formatMessage(boundMessages.atLeast, { min }));
  else if (max !== undefined) parts.push(intl.formatMessage(boundMessages.atMost, { max }));
  if (integer) parts.push(intl.formatMessage(messages.integer));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/**
 * A number in the task's unit. React Aria clamps it to the bounds when the field commits, and
 * with `integer` the input accepts no fraction digits. Clearing the field leaves it unanswered.
 */
export function NumberInput(props: InputProps<ValueNumberBody, ValueNumberConfig>) {
  const { config, value, onChange } = props;
  const intl = useIntl();
  return (
    <NumberField
      {...fieldProps(props)}
      description={range(intl, config)}
      unit={config.unit}
      value={value?.value ?? Number.NaN}
      onChange={(n) => onChange(Number.isNaN(n) ? undefined : { value: n })}
      minValue={config.minimum}
      maxValue={config.maximum}
      formatOptions={{ maximumFractionDigits: config.integer ? 0 : 10, useGrouping: false }}
    />
  );
}

/** Free text, on one line or several. Clearing it leaves it unanswered. */
export function TextInput(props: InputProps<ValueTextBody, ValueTextConfig>) {
  const { config, value, onChange } = props;
  const intl = useIntl();
  const Field = config.multiline ? TextArea : TextField;
  const max = config.maxLength ?? TEXT_MAX;
  return (
    <Field
      {...fieldProps(props)}
      description={
        config.maxLength ? intl.formatMessage(boundMessages.maxLength, { max }) : undefined
      }
      value={value?.text ?? ""}
      onChange={(text) => onChange(text === "" ? undefined : { text })}
      // The native limit counts UTF-16 units, so it is never looser than the schema's code points.
      maxLength={max}
    />
  );
}
