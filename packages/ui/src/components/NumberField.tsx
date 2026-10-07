import { NumberParser } from "@internationalized/number";
import { Minus, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Button,
  FieldError,
  Group,
  Input,
  NumberField as RACNumberField,
  type NumberFieldProps as RACNumberFieldProps,
  Text,
  useLocale,
  type ValidationResult,
} from "react-aria-components";
import { cn, type GuideProps, withClassName } from "../cn.ts";
import { buttonClasses } from "./Button.tsx";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses } from "./fields.ts";

export interface NumberFieldProps extends RACNumberFieldProps, GuideProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  placeholder?: string;
  /** Shown after the input, for example a UCUM unit such as `mm`. */
  unit?: string;
  /**
   * Called as the reader types, before the field commits (on blur, Enter or a step): the typed
   * text's number, or null once it is cleared; text that is no number yet ("-") is skipped. While
   * the field has focus its `value` stays the one it had, so typing is not reformatted. For work
   * that autosaves keystroke by keystroke (WP-52).
   */
  onTyping?: (value: number | null) => void;
}

/** A number input with stepper buttons, which React Aria names ("Increase", "Decrease"). */
export function NumberField({
  label,
  description,
  errorMessage,
  placeholder,
  unit,
  className,
  onTyping,
  ...props
}: NumberFieldProps) {
  const step = cn(buttonClasses("ghost", true), "h-full rounded-none border-0");
  const { locale } = useLocale();
  const parser = useMemo(
    () => new NumberParser(locale, props.formatOptions),
    [locale, props.formatOptions],
  );
  // The value when the field took focus or last committed: what the typed text replaces.
  const [frozen, setFrozen] = useState<{ value: number | undefined } | null>(null);
  const typed = (text: string) => {
    if (!onTyping) return;
    if (text.trim() === "") onTyping(null);
    else {
      const value = parser.parse(text.trim());
      if (!Number.isNaN(value)) onTyping(value);
    }
  };
  return (
    <RACNumberField
      {...props}
      value={frozen ? frozen.value : props.value}
      onChange={(value) => {
        // A commit (Enter, a step) is the field's own value from then on.
        if (frozen) setFrozen({ value });
        props.onChange?.(value);
      }}
      onFocus={(event) => {
        if (onTyping) setFrozen({ value: props.value });
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFrozen(null);
        props.onBlur?.(event);
      }}
      className={withClassName(className, fieldClasses)}
    >
      <FieldLabel label={label} required={props.isRequired} />
      <div className="flex items-center gap-2">
        <Group className="flex h-control min-w-0 flex-1 overflow-hidden rounded-control border border-line-strong bg-surface data-focus-within:focus-ring data-invalid:border-error data-disabled:opacity-50">
          <Button slot="decrement" className={step}>
            <Minus aria-hidden />
          </Button>
          <Input
            placeholder={placeholder}
            onInput={onTyping ? (event) => typed(event.currentTarget.value) : undefined}
            className="w-full min-w-0 flex-1 bg-transparent px-1 text-end font-mono text-sm text-fg outline-none placeholder:text-fg-muted"
          />
          <Button slot="increment" className={step}>
            <Plus aria-hidden />
          </Button>
        </Group>
        {unit && <span className="font-mono text-sm text-fg-muted">{unit}</span>}
      </div>
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
    </RACNumberField>
  );
}
