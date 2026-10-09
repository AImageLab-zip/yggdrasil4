import type { ReactElement, ReactNode } from "react";
import {
  Tooltip as RACTooltip,
  type TooltipProps as RACTooltipProps,
  TooltipTrigger,
} from "react-aria-components";

export interface TooltipProps extends Pick<RACTooltipProps, "placement" | "offset"> {
  /** What the tooltip says: a short description of the control, never the only way to learn it. */
  content: ReactNode;
  /**
   * The control it describes: a React Aria control (or one wrapped in its `Focusable`, which must
   * have an interactive role), so keyboard users see the tooltip too.
   */
  children: ReactElement;
  /** Milliseconds of hover before it shows; focus shows it at once. */
  delay?: number;
  isDisabled?: boolean;
}

/**
 * A short text shown on hover and keyboard focus (spec §17), in place of the browser's `title`,
 * which keyboard and touch users never see. Escape hides it.
 */
export function Tooltip({
  content,
  children,
  placement = "top",
  offset = 6,
  delay = 600,
  isDisabled,
}: TooltipProps) {
  return (
    <TooltipTrigger delay={delay} closeDelay={0} isDisabled={isDisabled}>
      {children}
      <RACTooltip
        placement={placement}
        offset={offset}
        // It never takes a click: what lies under it stays usable.
        className="pointer-events-none max-w-xs rounded-control bg-fg px-2 py-1 text-xs text-surface shadow-overlay"
      >
        {content}
      </RACTooltip>
    </TooltipTrigger>
  );
}
