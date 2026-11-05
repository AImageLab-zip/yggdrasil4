/**
 * A tool of the viewer toolbar: an icon, with its name and key in a tooltip (spec §12), as image
 * software shows its tools. Selected, it is filled; a tool that cannot be used on what is on
 * screen is disabled, faded, and keeps its place, so the toolbar looks the same in every project.
 */
import { cn, Kbd, ToggleButton, Tooltip } from "@yggdrasil/ui";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

export interface ToolButtonProps
  extends Omit<ComponentProps<typeof ToggleButton>, "children" | "aria-label"> {
  icon: LucideIcon;
  /** The tool's name: its accessible name and its tooltip. */
  label: string;
  /** The key that picks it, shown in the tooltip (as `Shift+L`). */
  keys?: string;
  /** Why it cannot be used now, shown in the tooltip under its name. */
  note?: string;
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
  className,
  ...props
}: ToolButtonProps) {
  return (
    <Tooltip
      content={<ToolTip label={label} keys={keys} note={note} />}
      placement="bottom"
      delay={300}
    >
      <ToggleButton
        {...props}
        aria-label={label}
        {...(keys && { "aria-keyshortcuts": keys })}
        className={cn(
          "size-9 rounded-control border-transparent bg-transparent px-0 first:rounded-control last:rounded-control ms-0 data-disabled:opacity-35 [&_svg]:size-[1.125rem]",
          typeof className === "string" ? className : undefined,
        )}
      >
        <Icon aria-hidden />
      </ToggleButton>
    </Tooltip>
  );
}
