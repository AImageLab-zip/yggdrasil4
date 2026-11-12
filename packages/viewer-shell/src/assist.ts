/**
 * Smart segment in viewers (spec §12): while the reader segments with an interactive processor
 * (SAM, for example), a click on the open series is a prompt rather than a brush stroke or a
 * vertex, and a drag a box around the object, or, when the reader picked a stroke, a scribble over
 * it or a lasso around it. The host (the workspace) owns the session, the prompts and the
 * proposals; a viewer converts the pointer into voxels of the series' canonical geometry and draws
 * the points and the box placed on the slice on screen, and the stroke while it is drawn.
 */
import { createContext, useContext } from "react";

/** A point the reader placed: a voxel `[i, j, k]` of the series, inside or outside the object. */
export interface AssistPoint {
  readonly index: readonly [number, number, number];
  /** The index axis across the view it was placed in: the slice is `index[axis]`. */
  readonly axis: 0 | 1 | 2;
  readonly positive: boolean;
}

/** A box the reader dragged on a slice: two opposite corners, voxels of the series. */
export interface AssistBox {
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  /** The index axis across the view it was dragged in: the slice is `from[axis]`. */
  readonly axis: 0 | 1 | 2;
}

export interface AssistLayer {
  /**
   * The series prompts go to, the colour of the label they segment, whether the processor takes
   * a box (a drag), and the stroke a drag draws instead (`scribble`: over what it marks;
   * `lasso`: around it), null for clicks and boxes; null when the tool is down.
   */
  readonly active: {
    readonly seriesId: string;
    readonly color: string;
    readonly box: boolean;
    readonly stroke: "scribble" | "lasso" | null;
    /**
     * Frame results (a video tracker): prompts go to the video's frames in the stack viewer, as
     * `[x, y, frame]` (the column, the row and the zero-based frame) across axis 2; volume views
     * leave them alone, and stack views leave other prompts alone.
     */
    readonly frames?: boolean;
  } | null;
  /** The points of the current prompt, drawn on their slice. */
  readonly points: readonly AssistPoint[];
  /** The box of the current prompt, drawn on its slice. */
  readonly box: AssistBox | null;
  /**
   * The reader clicked voxel `index` of series `seriesId` in a view across index axis `axis`;
   * `negative`: a point outside the object (right click, or Alt-click).
   */
  click(
    seriesId: string,
    index: readonly [number, number, number],
    axis: 0 | 1 | 2,
    negative: boolean,
  ): void;
  /** The reader dragged a box from voxel `from` to voxel `to` on one slice across `axis`. */
  drag(
    seriesId: string,
    from: readonly [number, number, number],
    to: readonly [number, number, number],
    axis: 0 | 1 | 2,
  ): void;
  /**
   * The reader drew the active stroke through voxels `path` (in order, on one slice across
   * `axis`); `negative`: over or around the background (right button, or Alt).
   */
  stroke(
    seriesId: string,
    path: readonly (readonly [number, number, number])[],
    axis: 0 | 1 | 2,
    negative: boolean,
  ): void;
}

export const AssistLayerContext = createContext<AssistLayer | null>(null);

/** The workspace's smart segment layer, or null where nothing provides it. */
export function useAssistLayer(): AssistLayer | null {
  return useContext(AssistLayerContext);
}
