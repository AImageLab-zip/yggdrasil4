import {
  Popover,
  type PopoverProps,
  Menu as RACMenu,
  MenuItem as RACMenuItem,
  type MenuItemProps as RACMenuItemProps,
  type MenuProps as RACMenuProps,
} from "react-aria-components";
import { cn, type GuideProps, withClassName } from "../cn.ts";
import { overlayClasses } from "./fields.ts";

export { MenuTrigger } from "react-aria-components";

export interface MenuProps<T> extends RACMenuProps<T>, GuideProps {
  placement?: PopoverProps["placement"];
}

/** A menu in its popover. Put it in a `MenuTrigger` after the trigger button. */
export function Menu<T extends object>({ placement, className, ...props }: MenuProps<T>) {
  return (
    <Popover placement={placement} className={cn(overlayClasses, "min-w-40 p-1")}>
      <RACMenu {...props} className={withClassName(className, "outline-none")} />
    </Popover>
  );
}

export interface MenuItemProps<T> extends RACMenuItemProps<T>, GuideProps {
  /** Destructive action: shown in the error colour. */
  danger?: boolean;
}

export function MenuItem<T extends object>({
  danger = false,
  className,
  ...props
}: MenuItemProps<T>) {
  return (
    <RACMenuItem
      {...props}
      className={withClassName(
        className,
        cn(
          "flex h-control items-center gap-2 rounded-control px-control-x text-sm outline-none cursor-default data-focused:bg-subtle data-disabled:opacity-50 [&_svg]:size-4",
          danger ? "text-error-fg" : "text-fg",
        ),
      )}
    />
  );
}
