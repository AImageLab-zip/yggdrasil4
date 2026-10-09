import type { ReactNode } from "react";
import {
  Dialog,
  DialogTrigger,
  Heading,
  Popover as RACPopover,
  type PopoverProps as RACPopoverProps,
} from "react-aria-components";
import { type GuideProps, withClassName } from "../cn.ts";
import { overlayClasses } from "./fields.ts";

export interface PopoverProps extends Omit<RACPopoverProps, "children">, GuideProps {
  /** Shown as the popover's heading, and its accessible name. */
  title?: string;
  /** Names the popover when it has no title. */
  "aria-label"?: string;
  children: ReactNode;
}

/**
 * Content anchored to the control that opened it (spec §17): settings, details, a short form.
 * Put it in a `PopoverTrigger` after its button. It is a non-modal dialog: focus moves into it,
 * Escape or a click outside closes it, and focus returns to the button.
 */
export function Popover({
  title,
  "aria-label": ariaLabel,
  children,
  className,
  "data-guide": guide,
  ...props
}: PopoverProps) {
  return (
    <RACPopover
      {...props}
      data-guide={guide}
      className={withClassName(className, `${overlayClasses} max-w-sm`)}
    >
      <Dialog
        aria-label={title ? undefined : ariaLabel}
        className="flex flex-col gap-2 p-3 outline-none"
      >
        {title && (
          <Heading slot="title" className="text-sm font-semibold">
            {title}
          </Heading>
        )}
        {children}
      </Dialog>
    </RACPopover>
  );
}

/** Opens a `Popover` from the button before it. */
export const PopoverTrigger = DialogTrigger;
