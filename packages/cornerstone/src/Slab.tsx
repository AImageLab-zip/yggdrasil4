/**
 * The slab of the volume viewer's Image group: the slice views show a projection through a
 * thickness of the volume (maximum, minimum or mean intensity) instead of one slice, the reading
 * tool for small bright structures such as lung nodules. A view state only: nothing is stored.
 */
import { Menu, MenuItem, MenuSection, MenuTrigger, Tooltip } from "@yggdrasil/ui";
import { ChevronDown, Layers } from "lucide-react";
import { Button as RACButton } from "react-aria-components";
import { defineMessage, defineMessages, useIntl } from "react-intl";

export type SlabMode = "mip" | "minip" | "mean";

export interface Slab {
  readonly mode: SlabMode;
  /** Millimetres. */
  readonly thickness: number;
}

/** The thicknesses offered, in millimetres. */
export const SLAB_THICKNESSES = [5, 10, 20, 40] as const;
const MODES: readonly SlabMode[] = ["mip", "minip", "mean"];

const messages = defineMessages({
  group: { id: "slab.group", defaultMessage: "Slab" },
  off: { id: "slab.off", defaultMessage: "One slice" },
  mip: { id: "slab.mip", defaultMessage: "Maximum intensity (MIP)" },
  minip: { id: "slab.minip", defaultMessage: "Minimum intensity (MinIP)" },
  mean: { id: "slab.mean", defaultMessage: "Mean intensity" },
  mipShort: { id: "slab.mipShort", defaultMessage: "MIP" },
  minipShort: { id: "slab.minipShort", defaultMessage: "MinIP" },
  meanShort: { id: "slab.meanShort", defaultMessage: "Mean" },
});
const thicknessMessage = defineMessage<{ mm: number }>({
  id: "slab.thickness",
  defaultMessage: "{mm} mm",
});
const shownMessage = defineMessage<{ mode: string; mm: number }>({
  id: "slab.shown",
  defaultMessage: "{mode} {mm} mm",
});

const SHORT = { mip: messages.mipShort, minip: messages.minipShort, mean: messages.meanShort };

const keyOf = (slab: Slab) => `${slab.mode}:${slab.thickness}`;

/** A slab from its menu key (`mip:10`); null for one slice. */
export function slabOf(key: string): Slab | null {
  const [mode, thickness] = key.split(":");
  const mm = Number(thickness);
  return MODES.includes(mode as SlabMode) && SLAB_THICKNESSES.some((t) => t === mm)
    ? { mode: mode as SlabMode, thickness: mm }
    : null;
}

/** The slab dropdown: its button says what is shown ("One slice", "MIP 10 mm"). */
export function SlabButton({
  slab,
  onChange,
}: {
  readonly slab: Slab | null;
  readonly onChange: (slab: Slab | null) => void;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(messages.group);
  const shown = slab
    ? intl.formatMessage(shownMessage, {
        mode: intl.formatMessage(SHORT[slab.mode]),
        mm: slab.thickness,
      })
    : intl.formatMessage(messages.off);
  return (
    <MenuTrigger>
      <Tooltip content={label} placement="bottom" delay={300}>
        <RACButton
          aria-label={`${label}: ${shown}`}
          className="inline-flex h-7.5 shrink-0 cursor-default items-center gap-1.5 rounded-control border border-line-strong/50 bg-bark-950/50 ps-2 pe-1.5 text-fg outline-none data-focus-visible:focus-ring data-hovered:border-line-strong data-pressed:bg-bark-200"
          data-guide="volume-slab"
        >
          <Layers aria-hidden className="size-3.75 shrink-0 text-fg-muted" />
          <span className="font-mono text-xs whitespace-nowrap">{shown}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
        </RACButton>
      </Tooltip>
      <Menu
        aria-label={label}
        placement="bottom end"
        selectionMode="single"
        selectedKeys={[slab ? keyOf(slab) : "off"]}
        onAction={(key) => {
          if (typeof key === "string") onChange(slabOf(key));
        }}
      >
        <MenuItem id="off" data-guide="volume-slab-off">
          {intl.formatMessage(messages.off)}
        </MenuItem>
        {MODES.map((mode) => (
          <MenuSection key={mode} title={intl.formatMessage(messages[mode])}>
            {SLAB_THICKNESSES.map((mm) => (
              <MenuItem
                key={mm}
                id={keyOf({ mode, thickness: mm })}
                data-guide={`volume-slab-${mode}-${mm}`}
              >
                {intl.formatMessage(thicknessMessage, { mm })}
              </MenuItem>
            ))}
          </MenuSection>
        ))}
      </Menu>
    </MenuTrigger>
  );
}
