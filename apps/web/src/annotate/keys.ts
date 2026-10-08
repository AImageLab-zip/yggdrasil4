/**
 * The task panel's keys (spec §12: a key for every tool), shared with the in-page guides that
 * name them (`guides/generate.ts`).
 */
import type { BrushMode } from "@yggdrasil/viewer-shell";

/** Arming the drawing tool of the first geometry task on screen with that geometry. */
export const TOOL_KEYS = { Point: "p", Box: "o", Polygon: "g" } as const;

/** Arming the hole tool on the selected polygon (WP-59). */
export const HOLE_KEY = "shift+g";

/** The brush modes of labelmap tasks. */
export const MODE_KEYS: Record<BrushMode, string> = {
  brush: "b",
  threshold: "t",
  eraser: "e",
  grow: "l",
};

/** Slice interpolation of the armed labelmap. */
export const INTERPOLATE_KEY = "i";

/** "Next item" from the reader's queue. */
export const NEXT_KEY = "n";
