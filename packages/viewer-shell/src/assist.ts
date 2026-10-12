/**
 * AI assist in viewers (WP-86, spec §12): while the reader works with an interactive processor,
 * a click on the open series is a prompt rather than a brush stroke or a vertex. The host (the
 * workspace) owns the session, the prompts and the proposals; a viewer converts the click into a
 * voxel of the series' canonical geometry and draws the points placed on the slice on screen.
 */
import { createContext, useContext } from "react";

/** A point the reader placed: a voxel `[i, j, k]` of the series, inside or outside the object. */
export interface AssistPoint {
  readonly index: readonly [number, number, number];
  /** The index axis across the view it was placed in: the slice is `index[axis]`. */
  readonly axis: 0 | 1 | 2;
  readonly positive: boolean;
}

export interface AssistLayer {
  /** The series clicks prompt on, and the colour of the label they segment; null when off. */
  readonly active: { readonly seriesId: string; readonly color: string } | null;
  /** The points of the current prompt, drawn on their slice. */
  readonly points: readonly AssistPoint[];
  /**
   * The reader clicked voxel `index` of series `seriesId` in a view across index axis `axis`;
   * `negative`: a point outside the object (Shift-click).
   */
  click(
    seriesId: string,
    index: readonly [number, number, number],
    axis: 0 | 1 | 2,
    negative: boolean,
  ): void;
}

export const AssistLayerContext = createContext<AssistLayer | null>(null);

/** The workspace's AI assist, or null where nothing provides it. */
export function useAssistLayer(): AssistLayer | null {
  return useContext(AssistLayerContext);
}
