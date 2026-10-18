/**
 * AI assist over a volume view (WP-86, spec §12): while the workspace's AI assist is on for this
 * series, the primary button places prompts instead of reaching Cornerstone's tools, the brush or
 * the shape tools: a click is a point inside the object, Shift-click a point outside it. The
 * overlay converts the click into a voxel of the series' canonical geometry (the index axis across
 * the view gives the slice) and draws the points placed on the slice on screen.
 */
import { Enums, type Types } from "@cornerstonejs/core";
import { type AssistLayer, useAssistLayer } from "@yggdrasil/viewer-shell";
import { useEffect, useReducer, useRef } from "react";
import { dot, indexToWorld, type Vec3, worldToIndex } from "./geometry.ts";
import type { ShapeView } from "./ShapeOverlay.tsx";
import { useTouchGuard } from "./touch.ts";

const vec = (p: Types.Point3 | readonly number[]): Vec3 => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];

/** The index axis of `direction` (a geometry's) most nearly along `normal`. */
export function axisAcross(direction: readonly (readonly number[])[], normal: Vec3): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 2;
  let score = -1;
  for (const axis of [0, 1, 2] as const) {
    const d = direction[axis];
    const along = d ? Math.abs(dot(vec(d), normal)) : 0;
    if (along > score) [best, score] = [axis, along];
  }
  return best;
}

export function AssistOverlay({ view, seriesId }: { view: ShapeView | null; seriesId: string }) {
  const layer = useAssistLayer();
  if (!layer || !view) return null;
  return <Assist layer={layer} view={view} seriesId={seriesId} />;
}

function Assist({
  layer,
  view,
  seriesId,
}: {
  layer: AssistLayer;
  view: ShapeView;
  seriesId: string;
}) {
  const element = view.viewport.element;
  const current = useRef(layer);
  current.current = layer;
  const on = () => current.current.active?.seriesId === seriesId;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useTouchGuard(element, on);
  useEffect(() => {
    element.addEventListener(Enums.Events.IMAGE_RENDERED, redraw);
    element.addEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
    return () => {
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, redraw);
      element.removeEventListener(Enums.Events.CAMERA_MODIFIED, redraw);
    };
  }, [element]);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      if (!on() || event.button !== 0 || event.isPrimary === false) return;
      const geometry = view.volume?.() ?? null;
      const normal = view.viewport.getCamera().viewPlaneNormal;
      if (!geometry || !normal) return;
      // Before Cornerstone's tools, the brush and the shape tools see it.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const box = element.getBoundingClientRect();
      const world = vec(
        view.viewport.canvasToWorld([event.clientX - box.left, event.clientY - box.top]),
      );
      const index = worldToIndex(geometry, world).map(Math.round) as [number, number, number];
      const inside = index.every((n, axis) => n >= 0 && n < (geometry.dimensions[axis] ?? 0));
      if (!inside) return;
      const axis = axisAcross(geometry.direction, vec(normal));
      current.current.click(seriesId, index, axis, event.shiftKey);
    };
    const swallow = (event: PointerEvent) => {
      if (on() && event.button === 0) event.stopImmediatePropagation();
    };
    element.addEventListener("pointerdown", down, { capture: true });
    element.addEventListener("pointerup", swallow, { capture: true });
    return () => {
      element.removeEventListener("pointerdown", down, { capture: true });
      element.removeEventListener("pointerup", swallow, { capture: true });
    };
  }, [element, view, seriesId]);

  const active = layer.active?.seriesId === seriesId ? layer.active : null;
  const geometry = active ? (view.volume?.() ?? null) : null;
  const normal = active ? view.viewport.getCamera().viewPlaneNormal : undefined;
  const focal = active ? view.viewport.getCamera().focalPoint : undefined;
  const marks: { x: number; y: number; positive: boolean; key: string }[] = [];
  if (active && geometry && normal && focal) {
    const axis = axisAcross(geometry.direction, vec(normal));
    const slice = Math.round(worldToIndex(geometry, vec(focal))[axis] ?? Number.NaN);
    for (const [order, point] of layer.points.entries()) {
      if (point.axis !== axis || point.index[axis] !== slice) continue;
      const world = indexToWorld(geometry, vec(point.index));
      const [x, y] = view.viewport.worldToCanvas([world[0], world[1], world[2]]);
      // The same voxel can be clicked twice: the order keeps the keys apart.
      marks.push({ x, y, positive: point.positive, key: `${order}:${point.index.join(",")}` });
    }
  }
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full overflow-hidden"
      data-guide="assist-overlay"
      data-active={active ? true : undefined}
      data-view={view.name}
    >
      {marks.map((mark) => (
        <g key={mark.key} data-guide="assist-point" data-positive={mark.positive}>
          <circle
            cx={mark.x}
            cy={mark.y}
            r={6}
            fill={mark.positive ? (active?.color ?? "#ffffff") : "#000000"}
            stroke="#ffffff"
            strokeWidth={1.5}
          />
          {!mark.positive && (
            <line
              x1={mark.x - 3}
              y1={mark.y}
              x2={mark.x + 3}
              y2={mark.y}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          )}
        </g>
      ))}
    </svg>
  );
}
