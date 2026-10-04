import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import {
  Button,
  composeRenderProps,
  FieldError,
  ListBox,
  ListBoxItem,
  type ListBoxItemProps,
  Popover,
  Select as RACSelect,
  type SelectProps as RACSelectProps,
  SelectValue,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { cn, type GuideProps, withClassName } from "../cn.ts";
import { buttonClasses } from "./Button.tsx";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses, overlayClasses } from "./fields.ts";

export interface SelectProps<T extends object>
  extends Omit<RACSelectProps<T>, "children">,
    GuideProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  items?: Iterable<T>;
  children: ReactNode | ((item: T) => ReactNode);
}

export function Select<T extends object>({
  label,
  description,
  errorMessage,
  items,
  children,
  className,
  ...props
}: SelectProps<T>) {
  return (
    <RACSelect {...props} className={withClassName(className, fieldClasses)}>
      <FieldLabel label={label} required={props.isRequired} />
      <Button
        className={cn(
          buttonClasses("secondary"),
          "justify-between font-normal data-pressed:bg-surface",
        )}
      >
        <SelectValue className="truncate data-placeholder:text-fg-muted" />
        <ChevronDown aria-hidden className="text-fg-muted" />
      </Button>
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
      <Popover className={cn(overlayClasses, "min-w-(--trigger-width)")}>
        <ListBox items={items} className="max-h-72 overflow-auto p-1 outline-none">
          {children}
        </ListBox>
      </Popover>
    </RACSelect>
  );
}

export interface SelectItemProps<T> extends ListBoxItemProps<T>, GuideProps {}

export function SelectItem<T extends object>({
  className,
  children,
  ...props
}: SelectItemProps<T>) {
  return (
    <ListBoxItem
      // Type-to-select needs the text, which the wrapping render function hides from React Aria.
      textValue={props.textValue ?? (typeof children === "string" ? children : undefined)}
      {...props}
      className={withClassName(
        className,
        "flex h-control items-center gap-2 rounded-control px-control-x text-sm text-fg outline-none cursor-default data-focused:bg-subtle data-disabled:opacity-50",
      )}
    >
      {composeRenderProps(children, (children, { isSelected }) => (
        <>
          <span className="flex-1 truncate">{children}</span>
          {isSelected && <Check aria-hidden className="size-4 text-ash-600" />}
        </>
      ))}
    </ListBoxItem>
  );
}
