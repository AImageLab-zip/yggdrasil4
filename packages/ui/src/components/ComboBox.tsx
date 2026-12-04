import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import {
  Button,
  FieldError,
  Group,
  Input,
  ListBox,
  Popover,
  ComboBox as RACComboBox,
  type ComboBoxProps as RACComboBoxProps,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { cn, type GuideProps, withClassName } from "../cn.ts";
import { FieldLabel } from "./FieldLabel.tsx";
import { descriptionClasses, errorClasses, fieldClasses, overlayClasses } from "./fields.ts";

export interface ComboBoxProps<T extends object>
  extends Omit<RACComboBoxProps<T>, "children">,
    GuideProps {
  label: string;
  description?: string;
  placeholder?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  /** What the list shows when the typed text matches nothing. */
  emptyText?: string;
  /**
   * The items, already filtered: the box does not filter them (with `inputValue`, the fully
   * controlled combo box). Leave it out to filter the children by their text (`defaultItems`).
   */
  items?: Iterable<T>;
  /** Items are `SelectItem`s, which give the text the box filters on (`textValue`). */
  children: ReactNode | ((item: T) => ReactNode);
}

/**
 * A text box with a list that narrows as one types (spec §17), for picking one of many: labels,
 * entries, people. A click (or focus) lists the items, typing narrows them, arrow keys move
 * through the list, Enter picks, Escape closes. With `emptyText`, the list also opens while it is
 * empty (results still loading, or no match) and fills in as the items arrive; without it, an
 * empty list stays closed, so it could never open on items that arrive after the typing did.
 */
export function ComboBox<T extends object>({
  label,
  description,
  placeholder,
  errorMessage,
  emptyText,
  items,
  children,
  className,
  menuTrigger = "focus",
  allowsEmptyCollection = emptyText !== undefined,
  ...props
}: ComboBoxProps<T>) {
  return (
    <RACComboBox
      {...props}
      menuTrigger={menuTrigger}
      allowsEmptyCollection={allowsEmptyCollection}
      items={items}
      className={withClassName(className, fieldClasses)}
    >
      <FieldLabel label={label} required={props.isRequired} />
      <Group className="relative flex h-control w-full min-w-0 items-center rounded-control border border-line-strong bg-surface text-sm text-fg data-focus-within:focus-ring data-invalid:border-error data-disabled:opacity-50">
        <Input
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 rounded-control bg-transparent ps-control-x text-sm text-fg outline-none placeholder:text-fg-muted"
        />
        <Button className="flex h-full w-control shrink-0 items-center justify-center text-fg-muted outline-none data-hovered:text-fg">
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      </Group>
      {description && (
        <Text slot="description" className={descriptionClasses}>
          {description}
        </Text>
      )}
      <FieldError className={errorClasses}>{errorMessage}</FieldError>
      <Popover className={cn(overlayClasses, "min-w-(--trigger-width)")}>
        <ListBox
          className="max-h-72 overflow-auto p-1 outline-none"
          renderEmptyState={() =>
            emptyText ? (
              <p className="px-control-x py-2 text-sm text-fg-muted">{emptyText}</p>
            ) : null
          }
        >
          {children}
        </ListBox>
      </Popover>
    </RACComboBox>
  );
}
