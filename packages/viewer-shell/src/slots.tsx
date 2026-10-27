/**
 * The slots plugins fill (spec §5): toolbar groups, viewer layouts and side panels. The shell owns
 * the page chrome; a plugin renders these components from inside its viewer and they appear in
 * the shell's zones (through portals, so they keep the plugin's React context).
 */
import type { ModalityPlugin, ViewerAsset, ViewerData } from "@yggdrasil/plugin-api";
import type { Target } from "@yggdrasil/specs";
import { ToggleButton } from "@yggdrasil/ui";
import { type ReactNode, useId, useState } from "react";
import { Group, ToggleButtonGroup } from "react-aria-components";
import { createPortal } from "react-dom";
import { defineMessages, useIntl } from "react-intl";
import { useShell } from "./context.ts";
import { useViewerCell } from "./hanging.tsx";

const messages = defineMessages({
  layouts: { id: "viewerShell.layouts", defaultMessage: "Layout" },
});

export interface ToolbarGroupProps {
  /** Names the group for assistive technology (localized by the plugin). */
  label: string;
  "data-guide"?: string;
  children: ReactNode;
}

/**
 * A group of controls in the viewer toolbar, or in the floating tool palette in focus mode.
 * Groups follow the undo and redo buttons in the order they mount; arrow keys move between all
 * the toolbar's controls.
 */
export function ToolbarGroup({ label, children, "data-guide": guide }: ToolbarGroupProps) {
  const { toolbar } = useShell();
  if (!toolbar) return null;
  return createPortal(
    <Group
      aria-label={label}
      data-guide={guide}
      className="flex items-center gap-1 border-s border-line ps-2"
    >
      {children}
    </Group>,
    toolbar,
  );
}

export interface SidePanelProps {
  /** The panel's heading (localized by the plugin). */
  title: string;
  "data-guide"?: string;
  children: ReactNode;
}

/** A titled section below the task panel: layers, presets, measurements. */
export function SidePanel({ title, children, "data-guide": guide }: SidePanelProps) {
  const { sidePanels } = useShell();
  const id = useId();
  if (!sidePanels) return null;
  return createPortal(
    <section
      aria-labelledby={id}
      data-guide={guide}
      className="flex flex-col gap-2 border-t border-line p-3"
    >
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      {children}
    </section>,
    sidePanels,
  );
}

/**
 * The layouts of `plugin` that it has a viewer component for, in descriptor order; with the
 * series' `assets`, only those the plugin says can show them (`layoutsFor`).
 */
export function viewerLayouts(plugin: ModalityPlugin, assets?: readonly ViewerAsset[]): string[] {
  const all = (plugin.descriptor.layouts ?? []).filter((layout) => plugin.viewers?.[layout]);
  if (!assets?.length || !plugin.layoutsFor) return all;
  const suited = new Set(plugin.layoutsFor(assets));
  return all.filter((layout) => suited.has(layout));
}

export interface ViewerSlotProps {
  plugin: ModalityPlugin;
  target: Target;
  /** The target's assets and their reader, which the host passes on to the viewer. */
  data: ViewerData;
  /** The manifest entry's default layout, used when the plugin has a viewer for it. */
  layout?: string;
  /** Shown when the plugin has no viewer component at all. */
  fallback: ReactNode;
  /** The volume shown of a series that holds several, and its change (`ViewerProps`). */
  volume?: number;
  onVolume?: (volume: number) => void;
}

/**
 * Renders a modality plugin's viewer for `target`. With more than one layout available, a toolbar
 * group switches between them; otherwise the manifest's layout (or the first) is used. In a cell
 * of a hanging protocol, the layout is the protocol's and there is no switch.
 */
export function ViewerSlot({
  plugin,
  target,
  data,
  layout: preferred,
  fallback,
  volume,
  onVolume,
}: ViewerSlotProps) {
  const intl = useIntl();
  const { shared } = useViewerCell();
  const layouts = viewerLayouts(plugin, data.assets);
  const [chosen, setChosen] = useState<string>();
  const layout = [chosen, preferred, layouts[0]].find(
    (candidate) => candidate !== undefined && layouts.includes(candidate),
  );
  const Viewer = layout === undefined ? undefined : plugin.viewers?.[layout];
  if (layout === undefined || !Viewer) return fallback;
  return (
    <>
      {layouts.length > 1 && !shared && (
        <ToolbarGroup label={intl.formatMessage(messages.layouts)} data-guide="viewer-layouts">
          <ToggleButtonGroup
            aria-label={intl.formatMessage(messages.layouts)}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[layout]}
            onSelectionChange={(keys) => {
              const [next] = keys;
              if (typeof next === "string") setChosen(next);
            }}
            className="flex"
          >
            {layouts.map((id) => (
              <ToggleButton key={id} id={id} className="font-mono text-xs">
                {id}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </ToolbarGroup>
      )}
      <Viewer
        key={`${target.kind}:${target.id}:${layout}`}
        target={target}
        layout={layout}
        assets={data.assets}
        read={data.read}
        {...(volume === undefined ? {} : { volume })}
        {...(onVolume ? { onVolume } : {})}
      />
    </>
  );
}
