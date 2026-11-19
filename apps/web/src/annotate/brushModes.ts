/**
 * The brush's modes as the toolbar and the task panel name and draw them (spec §12): the tool
 * buttons' tooltips and the panel's tool section say the same words.
 */
import {
  CircleDashed,
  Eraser,
  Lasso,
  type LucideIcon,
  Paintbrush,
  Sprout,
  SquareDashed,
} from "lucide-react";
import { defineMessages } from "react-intl";
import type { MODE_KEYS } from "./keys.ts";

export type BrushModeName = keyof typeof MODE_KEYS;

export const BRUSH_MODE_MESSAGES = defineMessages({
  brush: { id: "tasks.mode.brush", defaultMessage: "Brush" },
  eraser: { id: "tasks.mode.eraser", defaultMessage: "Eraser" },
  grow: { id: "tasks.mode.grow", defaultMessage: "Region grow" },
  lasso: { id: "tasks.mode.lasso", defaultMessage: "Lasso fill" },
  rectangle: { id: "tasks.mode.rectangle", defaultMessage: "Rectangle fill" },
  circle: { id: "tasks.mode.circle", defaultMessage: "Circle fill" },
});

export const BRUSH_ICONS: Record<BrushModeName, LucideIcon> = {
  brush: Paintbrush,
  eraser: Eraser,
  grow: Sprout,
  lasso: Lasso,
  rectangle: SquareDashed,
  circle: CircleDashed,
};
