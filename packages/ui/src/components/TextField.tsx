import {
  FieldError,
  Input,
  TextField as RACTextField,
  type TextFieldProps as RACTextFieldProps,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { type GuideProps, withClassName } from "../cn.ts";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses, inputClasses } from "./fields.ts";

export interface TextFieldProps extends Omit<RACTextFieldProps, "children">, GuideProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  placeholder?: string;
  /** Monospace input for IDs, coordinates and measurements. */
  mono?: boolean;
  /** The label is for screen readers only (a table row under a column header). */
  hideLabel?: boolean;
}

export function TextField({
  label,
  description,
  errorMessage,
  placeholder,
  mono = false,
  hideLabel = false,
  className,
  ...props
}: TextFieldProps) {
  return (
    <RACTextField {...props} className={withClassName(className, fieldClasses)}>
      <FieldLabel label={label} required={props.isRequired} hidden={hideLabel} />
      <Input
        placeholder={placeholder}
        className={mono ? `${inputClasses} font-mono` : inputClasses}
      />
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
    </RACTextField>
  );
}
