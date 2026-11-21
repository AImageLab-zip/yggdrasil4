/**
 * A tool of the viewer toolbar: an icon, with its name and key in a tooltip (spec §12), as image
 * software shows its tools. Selected, it is filled; a tool that cannot be used on what is on
 * screen is disabled, faded, and keeps its place, so the toolbar looks the same in every project.
 * The key is the shortcut registry's when the button names its shortcut (`shortcut`), so the
 * tooltip never says another key than the one that works.
 */
import { cn, Kbd, ToggleButton, Tooltip } from "@yggdrasil/ui";
import type { LucideIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useContext, useSyncExternalStore } from "react";
import { Button as RACButton, type ButtonProps as RACButtonProps } from "react-aria-components";
import { useIntl } from "react-intl";
import { keyLabels } from "./CheatSheet.tsx";
import { ShellContext } from "./context.ts";
import type { Shortcut } from "./shortcuts.ts";

/** The size and look every toolbar button shares, so their rows line up. */
const TOOL_CLASSES =
  "size-8 rounded-control border-transparent bg-transparent px-0 text-fg-muted first:rounded-control last:rounded-control ms-0 data-hovered:bg-bark-200 data-hovered:text-fg data-disabled:opacity-35 [&_svg]:size-[1.125rem]";

/** A selected tool: tinted, outlined and in the brand colour, as the reading room's tools are. */
const SELECTED_CLASSES =
  "data-selected:border-ash-600/60 data-selected:bg-ash-600/15 data-selected:text-ash-600 data-selected:data-hovered:bg-ash-600/25";

/** The keys of a registered shortcut as the platform names them (`Shift+A`), if it is registered. */
export function useShortcutKeys(id: string | undefined): string | undefined {
  const intl = useIntl();
  // Outside a workspace (a page's own toolbar, a test) there is no registry: no keys.
  const shell = useContext(ShellContext);
  const registry = shell?.shortcuts;
  const list = useSyncExternalStore(
    (listener) => registry?.subscribe(listener) ?? (() => {}),
    () => registry?.list() ?? NO_SHORTCUTS,
  );
  if (id === undefined || !registry) return undefined;
  const shortcut = list.find((candidate) => candidate.id === id);
  return shortcut && keyLabels(intl, shortcut.keys, registry.apple).join("+");
}

const NO_SHORTCUTS: readonly Shortcut[] = [];

export interface ToolButtonProps
  extends Omit<ComponentProps<typeof ToggleButton>, "children" | "aria-label"> {
  icon: LucideIcon;
  /** The tool's name: its accessible name and its tooltip. */
  label: string;
  /** The key that picks it, shown in the tooltip (as `Shift+L`). */
  keys?: string;
  /** The ID of its shortcut in the registry: its keys, read there, win over `keys`. */
  shortcut?: string;
  /** Why it cannot be used now, shown in the tooltip under its name. */
  note?: string;
  /** Where the tooltip opens: under the button in the toolbar, beside it in the side bar. */
  placement?: "bottom" | "start";
}

/** A tool's tooltip: its name and its key, and, when it cannot be used, why. */
export function ToolTip({
  label,
  keys,
  note,
}: {
  label: string;
  keys?: string | undefined;
  note?: string | undefined;
}) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex items-center gap-2 whitespace-nowrap">
        {label}
        {keys && <KeyCaps keys={keys} />}
      </span>
      {note && <span className="opacity-75">{note}</span>}
    </span>
  );
}

/** `Ctrl+Shift+Z` as key caps on a tooltip. */
function KeyCaps({ keys }: { keys: string }): ReactNode {
  // A `+` key itself stays one cap.
  const caps = keys === "+" ? ["+"] : keys.split("+").filter(Boolean);
  return (
    <span className="flex items-center gap-0.5">
      {caps.map((cap, index) => (
        <Kbd
          // Caps are positional (`Ctrl`, then `Z`) and never reorder: the index is their key.
          key={index}
          className="h-4 min-w-4 border-b border-surface/40 bg-transparent px-1 text-[0.6875rem] leading-none text-surface"
        >
          {cap}
        </Kbd>
      ))}
    </span>
  );
}

export function ToolButton({
  icon: Icon,
  label,
  keys,
  shortcut,
  note,
  placement = "bottom",
  className,
  ...props
}: ToolButtonProps) {
  const registered = useShortcutKeys(shortcut);
  const shown = registered ?? keys;
  return (
    <Tooltip
      content={<ToolTip label={label} keys={shown} note={note} />}
      placement={placement}
      delay={300}
    >
      <ToggleButton
        {...props}
        aria-label={label}
        {...(shown && { "aria-keyshortcuts": shown })}
        className={cn(
          TOOL_CLASSES,
          SELECTED_CLASSES,
          typeof className === "string" ? className : undefined,
        )}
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
  /** The ID of its shortcut in the registry: its keys, read there, win over `keys`. */
  shortcut?: string;
  /** One line under its name in the tooltip: what it does, or why it cannot be used now. */
  note?: string;
  /** Where the tooltip opens. */
  placement?: "bottom" | "start";
  /** A dot in its corner: something waits there (the page's tour, not taken yet). */
  dot?: boolean;
  "data-guide"?: string;
}

/** An action of the viewer toolbar (undo, pop out, interpolate): a `ToolButton` that does not stay pressed. */
export function ToolAction({
  icon: Icon,
  label,
  keys,
  shortcut,
  note,
  placement = "bottom",
  className,
  isDisabled = false,
  onPress,
  dot = false,
  ...props
}: ToolActionProps) {
  const registered = useShortcutKeys(shortcut);
  const shown = registered ?? keys;
  // Unavailable, it stays hoverable and focusable (aria-disabled) so its tooltip still names it:
  // a disabled button shows none, and the faded icons (Undo, Redo at rest) could not be told.
  return (
    <Tooltip
      content={<ToolTip label={label} keys={shown} note={note} />}
      placement={placement}
      delay={300}
    >
      <RACButton
        {...props}
        {...(isDisabled ? { "aria-disabled": true } : onPress ? { onPress } : {})}
        aria-label={label}
        {...(shown && { "aria-keyshortcuts": shown })}
        className={cn(
          TOOL_CLASSES,
          "inline-flex shrink-0 items-center justify-center border outline-none data-focus-visible:focus-ring data-pressed:bg-bark-300 aria-disabled:opacity-35 aria-disabled:data-hovered:bg-transparent aria-disabled:data-pressed:bg-transparent",
          dot && "relative",
          typeof className === "string" ? className : undefined,
        )}
      >
        <Icon aria-hidden />
        {dot && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-0.5 end-0.5 size-1.5 rounded-full bg-guide-amber"
            data-guide="guide-dot"
          />
        )}
      </RACButton>
    </Tooltip>
  );
}
