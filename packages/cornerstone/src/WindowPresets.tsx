/**
 * Window presets as tools of the viewer's Image group (spec §12): one button per preset, the
 * image's own window first, the one applied selected. With a single choice (the image's own
 * window: no presets for the modality) there are no buttons.
 */
import { ToolButton } from "@yggdrasil/viewer-shell";
import { Bone, Brain, HeartPulse, type LucideIcon, SunMedium, Wind } from "lucide-react";
import { ToggleButtonGroup } from "react-aria-components";
import { defineMessages, type IntlShape, useIntl } from "react-intl";
import type { WindowPreset } from "./stack.ts";

const names = defineMessages({
  group: { id: "windowPresets.group", defaultMessage: "Window presets" },
  image: { id: "windowPresets.image", defaultMessage: "Image default" },
  "soft-tissue": { id: "windowPresets.softTissue", defaultMessage: "Soft tissue" },
  lung: { id: "windowPresets.lung", defaultMessage: "Lung" },
  bone: { id: "windowPresets.bone", defaultMessage: "Bone" },
  brain: { id: "windowPresets.brain", defaultMessage: "Brain" },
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

export function WindowPresetButtons({
  presets,
  selected,
  onApply,
  guide,
}: {
  readonly presets: readonly WindowPreset[];
  /** The preset applied (`IMAGE_WINDOW` for the image's own window), if any. */
  readonly selected: string | null;
  /** Applies a preset; null is the image's own window. */
  readonly onApply: (preset: WindowPreset | null) => void;
  /** The viewer's `data-guide` prefix (`volume`, `stack`). */
  readonly guide: string;
}) {
  const intl = useIntl();
  if (presets.length === 0) return null;
  const ids = [IMAGE_WINDOW, ...presets.map(({ id }) => id)];
  return (
    <ToggleButtonGroup
      aria-label={intl.formatMessage(names.group)}
      selectionMode="single"
      selectedKeys={selected === null ? [] : [selected]}
      onSelectionChange={(keys) => {
        const [next] = keys;
        if (typeof next !== "string") return;
        onApply(presets.find(({ id }) => id === next) ?? null);
      }}
      className="flex"
      data-guide={`${guide}-window`}
    >
      {ids.map((id) => (
        <ToolButton
          key={id}
          id={id}
          icon={ICONS[id] ?? SunMedium}
          label={presetName(intl, id)}
          data-guide={`${guide}-window-${id}`}
        />
      ))}
    </ToggleButtonGroup>
  );
}
