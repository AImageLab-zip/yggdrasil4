import { Minus, Plus } from "lucide-react";
import {
  Button,
  FieldError,
  Group,
  Input,
  NumberField as RACNumberField,
  type NumberFieldProps as RACNumberFieldProps,
  Text,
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
}

/** A number input with stepper buttons, which React Aria names ("Increase", "Decrease"). */
export function NumberField({
  label,
  description,
  errorMessage,
  placeholder,
  unit,
  className,
  ...props
}: NumberFieldProps) {
  const step = cn(buttonClasses("ghost", true), "h-full rounded-none border-0");
  return (
    <RACNumberField {...props} className={withClassName(className, fieldClasses)}>
      <FieldLabel label={label} required={props.isRequired} />
      <div className="flex items-center gap-2">
        <Group className="flex h-control min-w-0 flex-1 overflow-hidden rounded-control border border-line-strong bg-surface data-focus-within:focus-ring data-invalid:border-error data-disabled:opacity-50">
          <Button slot="decrement" className={step}>
            <Minus aria-hidden />
          </Button>
          <Input
            placeholder={placeholder}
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
