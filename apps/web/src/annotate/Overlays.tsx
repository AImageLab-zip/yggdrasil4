/**
 * The viewer toolbar's Overlays control (spec §12): every mask and shape drawn over the image off
 * and on again (Q), and the masks' opacity behind a small button, without opening the Answers
 * panel. Off is a view of this page only: nothing is stored, and the per-label controls under each
 * task keep their own settings.
 */
import { Popover, PopoverTrigger, Slider } from "@yggdrasil/ui";
import { ToolAction, ToolButton, ToolbarGroup, useShortcut } from "@yggdrasil/viewer-shell";
import { Layers2, SlidersHorizontal } from "lucide-react";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  group: { id: "overlays.group", defaultMessage: "Overlays" },
  toggle: { id: "overlays.toggle", defaultMessage: "Show masks and shapes" },
  opacity: { id: "overlays.opacity", defaultMessage: "Mask opacity" },
  hidden: { id: "overlays.hidden", defaultMessage: "Hidden: press again to show them." },
});

/** The key that hides and shows the overlays (O is the box tool's). */
export const OVERLAYS_KEY = "q";

export function OverlaysControl({
  shown,
  onShown,
  opacity,
  onOpacity,
  masks,
}: {
  /** Whether masks and shapes are drawn over the image. */
  shown: boolean;
  onShown: (shown: boolean) => void;
  /** The masks' opacity, 0 to 1. */
  opacity: number;
  onOpacity: (opacity: number) => void;
  /** Whether there are masks, whose opacity the control sets. */
  masks: boolean;
}) {
  const intl = useIntl();
  const label = intl.formatMessage(messages.toggle);
  useShortcut({
    id: "overlays.toggle",
    keys: OVERLAYS_KEY,
    label,
    group: intl.formatMessage(messages.group),
    run: () => onShown(!shown),
  });
  return (
    <ToolbarGroup label={intl.formatMessage(messages.group)} section="view" data-guide="overlays">
      <ToolButton
        icon={Layers2}
        label={label}
        shortcut="overlays.toggle"
        {...(!shown && { note: intl.formatMessage(messages.hidden) })}
        isSelected={shown}
        onChange={onShown}
        data-guide="overlays-toggle"
      />
      {masks && (
        <PopoverTrigger>
          <ToolAction
            icon={SlidersHorizontal}
            label={intl.formatMessage(messages.opacity)}
            data-guide="overlays-opacity"
          />
          <Popover title={intl.formatMessage(messages.opacity)} placement="bottom">
            <Slider
              label={intl.formatMessage(messages.opacity)}
              unit="%"
              minValue={0}
              maxValue={100}
              step={5}
              value={Math.round(opacity * 100)}
              onChange={(value) => onOpacity(value / 100)}
              className="w-48"
            />
          </Popover>
        </PopoverTrigger>
      )}
    </ToolbarGroup>
  );
}
