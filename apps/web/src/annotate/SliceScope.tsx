/**
 * "This slice | All" over the task panel's lists of labels painted and shapes drawn (spec §12):
 * on a volume, or a stack of images, the lists show by default what lies on the slice of the
 * current view (`ViewSlices`: the view the reader last pressed, scrolled or touched), updated as
 * the reader scrolls; "All" lists everything. 2D images have no switch: the list is all there is.
 */
import type { Target } from "@yggdrasil/specs";
import { ToggleButton } from "@yggdrasil/ui";
import {
  type Labelmap,
  maskSlice,
  sliceCounts,
  useViewSlice,
  type ViewSlice,
  type ViewSlices,
} from "@yggdrasil/viewer-shell";
import { useEffect, useMemo, useState } from "react";
import { ToggleButtonGroup } from "react-aria-components";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  scope: { id: "sliceScope.label", defaultMessage: "Show" },
  slice: { id: "sliceScope.slice", defaultMessage: "This slice" },
  all: { id: "sliceScope.all", defaultMessage: "All" },
  empty: { id: "sliceScope.empty", defaultMessage: "Nothing on this slice." },
});

export type SliceScopeValue = "slice" | "all";

/**
 * The slice a list of `target`'s annotations follows, or null when it lists everything: no view
 * of the target's series moves through slices, the target is one image, or the reader chose All.
 */
export function useSliceScope(
  target: Target,
  /** Where the views report; the workspace's shape layer's when absent. */
  slices?: ViewSlices,
): {
  /** Whether the switch is offered. */
  readonly offered: boolean;
  readonly scope: SliceScopeValue;
  readonly setScope: (scope: SliceScopeValue) => void;
  /** The current view's slice while the list follows it. */
  readonly slice: ViewSlice | null;
} {
  const [scope, setScope] = useState<SliceScopeValue>("slice");
  const shown = useViewSlice(slices);
  const offered =
    target.kind === "series" && shown !== null && shown.sliced && shown.seriesId === target.id;
  return { offered, scope, setScope, slice: offered && scope === "slice" ? shown : null };
}

/** The switch itself. */
export function SliceScope({
  scope,
  onChange,
}: {
  scope: SliceScopeValue;
  onChange: (scope: SliceScopeValue) => void;
}) {
  const intl = useIntl();
  return (
    <ToggleButtonGroup
      aria-label={intl.formatMessage(messages.scope)}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[scope]}
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        if (key === "slice" || key === "all") onChange(key);
      }}
      className="ms-auto flex"
      data-guide="slice-scope"
    >
      <ToggleButton id="slice" className="h-6 px-2 text-xs" data-guide="slice-scope-slice">
        {intl.formatMessage(messages.slice)}
      </ToggleButton>
      <ToggleButton id="all" className="h-6 px-2 text-xs" data-guide="slice-scope-all">
        {intl.formatMessage(messages.all)}
      </ToggleButton>
    </ToggleButtonGroup>
  );
}

/** Said in place of a list that has nothing on the slice shown. */
export function NothingOnSlice() {
  const intl = useIntl();
  return (
    <p className="px-2 text-xs text-fg-muted" data-guide="slice-scope-empty">
      {intl.formatMessage(messages.empty)}
    </p>
  );
}

/**
 * How many voxels of each value the slice of `labelmap` that `slice` shows holds, recounted when
 * the mask changes (at most once per animation frame); null when not following a slice (or the
 * mask is not in memory). A plane outside the volume holds nothing.
 */
export function useMaskSlice(
  labelmap: Labelmap | null,
  slice: ViewSlice | null,
): {
  readonly counts: ReadonlyMap<number, number>;
  /** The index axis across the slice, for its voxels' area. */
  readonly axis: 0 | 1 | 2;
} | null {
  const plane = slice?.plane?.patient ? slice.plane : undefined;
  const position = labelmap && plane ? maskSlice(labelmap.geometry, plane) : undefined;
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!labelmap) return;
    let pending = false;
    let handle = 0;
    const stop = labelmap.subscribe(() => {
      if (pending) return;
      pending = true;
      handle = requestAnimationFrame(() => {
        pending = false;
        setVersion((count) => count + 1);
      });
    });
    return () => {
      stop();
      cancelAnimationFrame(handle);
    };
  }, [labelmap]);
  const axis = position?.axis;
  const index = position?.index;
  const outside = position === null;
  // `version` counts the mask's changes: the slice is counted again.
  return useMemo(() => {
    if (!labelmap || (axis === undefined && !outside)) return null;
    if (axis === undefined || index === undefined) return { counts: new Map(), axis: 2 };
    return {
      counts: sliceCounts(labelmap.geometry.dimensions, labelmap.voxels, axis, index),
      axis,
    };
  }, [labelmap, axis, index, outside, version]);
}
