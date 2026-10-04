import type { ReactNode } from "react";
import {
  FieldError,
  CheckboxGroup as RACCheckboxGroup,
  type CheckboxGroupProps as RACCheckboxGroupProps,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { type GuideProps, withClassName } from "../cn.ts";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses } from "./fields.ts";

export interface CheckboxGroupProps extends Omit<RACCheckboxGroupProps, "children">, GuideProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  /** `Checkbox`es with a `value`. */
  children: ReactNode;
}

export function CheckboxGroup({
  label,
  description,
  errorMessage,
  children,
  className,
  ...props
}: CheckboxGroupProps) {
  return (
    <RACCheckboxGroup {...props} className={withClassName(className, fieldClasses)}>
      <FieldLabel label={label} required={props.isRequired} />
      <div className="flex flex-col gap-1 [&>*]:min-h-control">{children}</div>
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
    </RACCheckboxGroup>
  );
}
