/**
 * A tool of the viewer toolbar: an icon, with its name and key in a tooltip (spec §12), as image
 * software shows its tools. Selected, it is filled; a tool that cannot be used on what is on
 * screen is disabled, faded, and keeps its place, so the toolbar looks the same in every project.
 */
import { cn, Kbd, ToggleButton, Tooltip } from "@yggdrasil/ui";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button as RACButton, type ButtonProps as RACButtonProps } from "react-aria-components";

/** The size and look every toolbar button shares, so their rows and captions line up. */
const TOOL_CLASSES =
  "size-9 rounded-control border-transparent bg-transparent px-0 first:rounded-control last:rounded-control ms-0 data-disabled:opacity-35 [&_svg]:size-[1.125rem]";

export interface ToolButtonProps
  extends Omit<ComponentProps<typeof ToggleButton>, "children" | "aria-label"> {
  icon: LucideIcon;
  /** The tool's name: its accessible name and its tooltip. */
  label: string;
  /** The key that picks it, shown in the tooltip (as `Shift+L`). */
  keys?: string;
  /** Why it cannot be used now, shown in the tooltip under its name. */
  note?: string;
  /** Where the tooltip opens: under the button in the toolbar, beside it in the side bar. */
  placement?: "bottom" | "start";
}

/** A tool's tooltip: its name, its key and, when it cannot be used, why. */
export function ToolTip({ label, keys, note }: { label: string; keys?: string; note?: string }) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex items-center gap-2">
        {label}
        {keys && <Kbd className="border-surface/40 bg-transparent text-surface">{keys}</Kbd>}
      </span>
      {note && <span className="opacity-75">{note}</span>}
    </span>
  );
}

export function ToolButton({
  icon: Icon,
  label,
  keys,
  note,
  placement = "bottom",
  className,
  ...props
}: ToolButtonProps) {
  return (
    <Tooltip
      content={<ToolTip label={label} keys={keys} note={note} />}
      placement={placement}
      delay={300}
    >
      <ToggleButton
        {...props}
        aria-label={label}
        {...(keys && { "aria-keyshortcuts": keys })}
        className={cn(TOOL_CLASSES, typeof className === "string" ? className : undefined)}
      >
        <Icon aria-hidden />
      </ToggleButton>
    </Tooltip>
  );
}

export interface ToolActionProps extends Omit<RACButtonProps, "children" | "aria-label"> {
  icon: LucideIcon;
  /** What it does: its accessible name and its tooltip. */
  label: string;
  /** Its key, shown in the tooltip. */
  keys?: string;
  /** One line under its name in the tooltip: what it does, or why it cannot be used now. */
  note?: string;
  "data-guide"?: string;
}

/** An action of the viewer toolbar (undo, pop out, interpolate): a `ToolButton` that does not stay pressed. */
export function ToolAction({
  icon: Icon,
  label,
  keys,
  note,
  className,
  ...props
}: ToolActionProps) {
  return (
    <Tooltip
      content={<ToolTip label={label} keys={keys} note={note} />}
      placement="bottom"
      delay={300}
    >
      <RACButton
        {...props}
        aria-label={label}
        {...(keys && { "aria-keyshortcuts": keys })}
        className={cn(
          TOOL_CLASSES,
          "inline-flex items-center justify-center text-fg outline-none data-focus-visible:focus-ring data-hovered:bg-subtle",
          typeof className === "string" ? className : undefined,
        )}
      >
        <Icon aria-hidden />
      </RACButton>
    </Tooltip>
  );
}
