import type { InputProps } from "@yggdrasil/plugin-api";
import type {
  ValueNumberBody,
  ValueNumberConfig,
  ValueTextBody,
  ValueTextConfig,
} from "@yggdrasil/specs";
import { NumberField, TextArea, TextField } from "@yggdrasil/ui";
import { useState } from "react";
import { defineMessage, type IntlShape, useIntl } from "react-intl";

/** The body schema's limit on free text. */
export const TEXT_MAX = 20000;

const boundMessages = {
  left: defineMessage<{ left: number }>({
    id: "values.charactersLeft",
    defaultMessage: "{left, plural, one {# character} other {# characters}} left.",
  }),
};

/** An empty free-text answer's hint, when the host gives none. */
const textMessages = {
  placeholder: defineMessage({ id: "values.textPlaceholder", defaultMessage: "Write here…" }),
};

/** The range as a placeholder: "0–100", "≥ 0", "≤ 100". */
const rangeMessages = {
  between: defineMessage<{ min: number; max: number }>({
    id: "values.range",
    defaultMessage: "{min, number}–{max, number}",
  }),
  atLeast: defineMessage<{ min: number }>({
    id: "values.rangeAtLeast",
    defaultMessage: "≥ {min, number}",
  }),
  atMost: defineMessage<{ max: number }>({
    id: "values.rangeAtMost",
    defaultMessage: "≤ {max, number}",
  }),
};

/** Why a typed number is no answer. */
const invalidMessages = {
  between: defineMessage<{ min: number; max: number }>({
    id: "values.invalidBetween",
    defaultMessage: "Enter a number from {min, number} to {max, number}. Not saved.",
  }),
  atLeast: defineMessage<{ min: number }>({
    id: "values.invalidAtLeast",
    defaultMessage: "Enter a number of at least {min, number}. Not saved.",
  }),
  atMost: defineMessage<{ max: number }>({
    id: "values.invalidAtMost",
    defaultMessage: "Enter a number of at most {max, number}. Not saved.",
  }),
  integer: defineMessage({
    id: "values.invalidInteger",
    defaultMessage: "Enter a whole number. Not saved.",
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

function placeholder(intl: IntlShape, { minimum: min, maximum: max }: ValueNumberConfig) {
  if (min !== undefined && max !== undefined)
    return intl.formatMessage(rangeMessages.between, { min, max });
  if (min !== undefined) return intl.formatMessage(rangeMessages.atLeast, { min });
  if (max !== undefined) return intl.formatMessage(rangeMessages.atMost, { max });
  return undefined;
}

/** Why `n` is no answer of the task, or undefined when it is one. */
export function invalidNumber(
  intl: IntlShape,
  n: number,
  { minimum: min, maximum: max, integer }: ValueNumberConfig,
): string | undefined {
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
    if (min !== undefined && max !== undefined)
      return intl.formatMessage(invalidMessages.between, { min, max });
    if (min !== undefined) return intl.formatMessage(invalidMessages.atLeast, { min });
    if (max !== undefined) return intl.formatMessage(invalidMessages.atMost, { max });
  }
  if (integer && !Number.isInteger(n)) return intl.formatMessage(invalidMessages.integer);
  return undefined;
}

/**
 * A number in the task's unit, its range as the placeholder. A number outside the bounds (or a
 * fraction where the task wants whole numbers) stays as typed, marked invalid with the range,
 * and is never saved: the answer keeps its last valid value until the reader corrects it.
 * Clearing the field leaves it unanswered. The typed text's number is the answer as it is typed
 * (it autosaves before the field commits, so a closed tab or a Lock keeps it).
 */
export function NumberInput(props: InputProps<ValueNumberBody, ValueNumberConfig>) {
  const { config, value, onChange } = props;
  const intl = useIntl();
  // A typed number that is no answer, shown with its reason until it is corrected.
  const [rejected, setRejected] = useState<{ value: number; reason: string } | null>(null);
  const take = (n: number | null) => {
    if (n === null) {
      setRejected(null);
      onChange(undefined);
      return;
    }
    const reason = invalidNumber(intl, n, config);
    if (reason) {
      setRejected({ value: n, reason });
      return;
    }
    setRejected(null);
    onChange({ value: n });
  };
  const errorMessage = rejected?.reason ?? props.errorMessage;
  return (
    <NumberField
      {...fieldProps(props)}
      isInvalid={errorMessage !== undefined}
      errorMessage={errorMessage}
      placeholder={placeholder(intl, config)}
      unit={config.unit}
      value={rejected ? rejected.value : (value?.value ?? Number.NaN)}
      onChange={(n) => take(Number.isNaN(n) ? null : n)}
      onTyping={take}
      formatOptions={{ maximumFractionDigits: 10, useGrouping: false }}
    />
  );
}

/** Free text, on one line or several. Clearing it leaves it unanswered. */
export function TextInput(props: InputProps<ValueTextBody, ValueTextConfig>) {
  const { config, value, onChange, placeholder: hint } = props;
  const intl = useIntl();
  const Field = config.multiline ? TextArea : TextField;
  const max = config.maxLength ?? TEXT_MAX;
  const length = value?.text.length ?? 0;
  return (
    <Field
      {...fieldProps(props)}
      // The limit shows once it is near (the last tenth), as what is left.
      description={
        config.maxLength && length >= max * 0.9
          ? intl.formatMessage(boundMessages.left, { left: Math.max(0, max - length) })
          : undefined
      }
      // The host's hint ("Start dictating…" where it can dictate), else "Write here…".
      placeholder={hint ?? intl.formatMessage(textMessages.placeholder)}
      value={value?.text ?? ""}
      // Dictation recordings stay with the text as it is edited.
      onChange={(text) => onChange(text === "" ? undefined : { ...value, text })}
      // The native limit counts UTF-16 units, so it is never looser than the schema's code points.
      maxLength={max}
      // A report grows with its text; the task panel scrolls, the box does not.
      {...(config.multiline && { autoGrow: true })}
    />
  );
}
