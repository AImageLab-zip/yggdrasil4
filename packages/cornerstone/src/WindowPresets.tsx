/**
 * Window presets of the viewer's Image group (spec §12): one dropdown, the image's own window
 * first, the one applied ticked, and Invert beside it.
 */
import { utilities } from "@cornerstonejs/core";
import { Menu, MenuItem, MenuTrigger, Tooltip } from "@yggdrasil/ui";
import { ToolButton, useShortcut } from "@yggdrasil/viewer-shell";
import {
  Bone,
  Brain,
  ChevronDown,
  HeartPulse,
  type LucideIcon,
  SunMedium,
  SunMoon,
  Wind,
} from "lucide-react";
import { Button as RACButton } from "react-aria-components";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import type { WindowPreset } from "./stack.ts";

const names = defineMessages({
  group: { id: "windowPresets.group", defaultMessage: "Window presets" },
  image: { id: "windowPresets.image", defaultMessage: "Image default" },
  "soft-tissue": { id: "windowPresets.softTissue", defaultMessage: "Soft tissue" },
  lung: { id: "windowPresets.lung", defaultMessage: "Lung" },
  bone: { id: "windowPresets.bone", defaultMessage: "Bone" },
  brain: { id: "windowPresets.brain", defaultMessage: "Brain" },
  invert: { id: "windowPresets.invert", defaultMessage: "Invert" },
});
const windowValues = defineMessage<{ width: number; center: number }>({
  id: "windowPresets.values",
  defaultMessage: "W {width} L {center}",
});

const ICONS: Record<string, LucideIcon> = {
  image: SunMedium,
  "soft-tissue": HeartPulse,
  lung: Wind,
  bone: Bone,
  brain: Brain,
};

/** The ID of the image's own window among the presets. */
export const IMAGE_WINDOW = "image";

/** A preset's name (`IMAGE_WINDOW` for the image's own window). */
export function presetName(intl: IntlShape, id: string): string {
  const message = names[id as keyof typeof names];
  return message ? intl.formatMessage(message) : id;
}

/** A window as the overlays show it, rounded: what tells whether a preset is applied. */
export interface ShownWindow {
  readonly width: number;
  readonly center: number;
}

/**
 * A view's range as a window to keep (the workspace's address), to a tenth: opened again, it gives
 * back the same range (exactly for whole-number bounds, whose centre may be a half), where the
 * overlay's rounded window is half a unit off.
 */
export function exactWindow(range: { lower: number; upper: number }): ShownWindow {
  const { windowWidth, windowCenter } = utilities.windowLevel.toWindowLevel(
    range.lower,
    range.upper,
  );
  const tenths = (value: number) => Math.round(value * 10) / 10;
  return { width: tenths(windowWidth), center: tenths(windowCenter) };
}

/**
 * The preset applied to a window shown: the one last chosen while the window is still the one it
 * set, else a preset whose values it has.
 */
export function appliedPreset(
  presets: readonly WindowPreset[],
  shown: ShownWindow | undefined,
  chosen: { readonly id: string; readonly window: ShownWindow } | null,
): string | null {
  if (!shown) return null;
  const same = (a: ShownWindow) =>
    Math.abs(a.width - shown.width) <= 1 && Math.abs(a.center - shown.center) <= 1;
  if (chosen && same(chosen.window)) return chosen.id;
  return presets.find((preset) => same(preset))?.id ?? null;
}

/**
 * The window presets as one dropdown of the Image group: its button shows the window on screen
 * (`W 400 L 40`), its menu the image's own window and the presets with their values, the one
 * applied ticked. With no presets for the modality, the image's own window is the one entry.
 */
export function WindowPresetButtons({
  presets,
  selected,
  shown,
  onApply,
  guide,
}: {
  readonly presets: readonly WindowPreset[];
  /** The preset applied (`IMAGE_WINDOW` for the image's own window), if any. */
  readonly selected: string | null;
  /** The window on screen, rounded, when known. */
  readonly shown?: ShownWindow | undefined;
  /** Applies a preset; null is the image's own window. */
  readonly onApply: (preset: WindowPreset | null) => void;
  /** The viewer's `data-guide` prefix (`volume`, `stack`). */
  readonly guide: string;
}) {
  const intl = useIntl();
  // Without presets (an MR, a radiograph) the dropdown still shows the window and goes back to
  // the image's own; with neither (a colour picture) there is nothing to show.
  if (presets.length === 0 && !shown) return null;
  const label = intl.formatMessage(names.group);
  const values = (window: ShownWindow) =>
    intl.formatMessage(windowValues, { width: window.width, center: window.center });
  return (
    <MenuTrigger>
      <Tooltip content={label} placement="bottom" delay={300}>
        <RACButton
          aria-label={shown ? `${label}: ${values(shown)}` : label}
          className="inline-flex h-7.5 shrink-0 cursor-default items-center gap-1.5 rounded-control border border-line-strong/50 bg-bark-950/50 ps-2 pe-1.5 text-fg outline-none data-focus-visible:focus-ring data-hovered:border-line-strong data-pressed:bg-bark-200"
          data-guide={`${guide}-window`}
        >
          <SunMedium aria-hidden className="size-3.75 shrink-0 text-fg-muted" />
          <span className="font-mono text-xs whitespace-nowrap tabular-nums">
            {shown ? values(shown) : presetName(intl, selected ?? IMAGE_WINDOW)}
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
        </RACButton>
      </Tooltip>
      <Menu
        aria-label={label}
        placement="bottom end"
        selectionMode="single"
        selectedKeys={selected === null ? [] : [selected]}
        onAction={(key) => {
          if (typeof key !== "string") return;
          onApply(presets.find(({ id }) => id === key) ?? null);
        }}
      >
        <MenuItem
          id={IMAGE_WINDOW}
          textValue={presetName(intl, IMAGE_WINDOW)}
          data-guide={`${guide}-window-${IMAGE_WINDOW}`}
        >
          <SunMedium aria-hidden className="text-fg-muted" />
          <span className="flex-1 whitespace-nowrap">{presetName(intl, IMAGE_WINDOW)}</span>
        </MenuItem>
        {presets.map((preset) => {
          const Icon = ICONS[preset.id] ?? SunMedium;
          return (
            <MenuItem
              key={preset.id}
              id={preset.id}
              textValue={presetName(intl, preset.id)}
              data-guide={`${guide}-window-${preset.id}`}
            >
              <Icon aria-hidden className="text-fg-muted" />
              <span className="flex-1 whitespace-nowrap">{presetName(intl, preset.id)}</span>
              <span className="ms-4 font-mono text-xs whitespace-nowrap text-fg-muted tabular-nums">
                {values({ width: preset.width, center: preset.center })}
              </span>
            </MenuItem>
          );
        })}
      </Menu>
    </MenuTrigger>
  );
}

/** Invert (spec §12): shows the image's grey scale the other way round, in every view of it. */
export function InvertButton({
  inverted,
  onChange,
  guide,
}: {
  readonly inverted: boolean;
  readonly onChange: (inverted: boolean) => void;
  /** The viewer's `data-guide` prefix (`volume`, `stack`). */
  readonly guide: string;
}) {
  const intl = useIntl();
  return (
    <ToolButton
      icon={SunMoon}
      label={intl.formatMessage(names.invert)}
      shortcut="window.invert"
      isSelected={inverted}
      onChange={onChange}
      data-guide={`${guide}-invert`}
    />
  );
}

/** Keys 1 to 5: the image's own window, then the presets in order. */
const PRESET_KEYS = ["1", "2", "3", "4", "5"] as const;

/**
 * The window presets' and Invert's keys (1 the image's own window, 2 to 5 the presets, I Invert),
 * listed in the shortcuts dialog. Fallbacks: a task's key on the same character wins.
 */
export function useImageKeys({
  enabled,
  group,
  presets,
  onApply,
  invert,
}: {
  readonly enabled: boolean;
  /** The cheat-sheet group (the viewer's). */
  readonly group: string;
  /** Empty when the dropdown is not shown. */
  readonly presets: readonly WindowPreset[] | null;
  readonly onApply: (preset: WindowPreset | null) => void;
  /** Toggles Invert; none when there is no Invert. */
  readonly invert: (() => void) | null;
}): void {
  const intl = useIntl();
  const entries = presets === null ? [] : [null, ...presets];
  const slot = (index: number) => {
    const key = PRESET_KEYS[index];
    const entry = entries[index];
    if (!enabled || key === undefined || entry === undefined) return null;
    return {
      id: `window.preset-${key}`,
      keys: key,
      label: presetName(intl, entry?.id ?? IMAGE_WINDOW),
      group,
      run: () => onApply(entry),
      fallback: true,
    };
  };
  useShortcut(slot(0));
  useShortcut(slot(1));
  useShortcut(slot(2));
  useShortcut(slot(3));
  useShortcut(slot(4));
  useShortcut(
    enabled && invert
      ? {
          id: "window.invert",
          keys: "i",
          label: intl.formatMessage(names.invert),
          group,
          run: invert,
          fallback: true,
        }
      : null,
  );
}
