// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import {
  Labelmap,
  type LabelmapDiff,
  type LabelmapLayer,
  LabelmapLayerContext,
} from "@yggdrasil/viewer-shell";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabelmapOverlay } from "../src/LabelmapOverlay.tsx";
import type { ShapeView } from "../src/ShapeOverlay.tsx";

// The overlay listens to two Cornerstone events; nothing else of Cornerstone runs here.
vi.mock("@cornerstonejs/core", () => ({
  Enums: { Events: { CAMERA_MODIFIED: "camera-modified", IMAGE_RENDERED: "image-rendered" } },
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

const geometry = {
  dimensions: [8, 8, 1] as [number, number, number],
  spacing: [1, 1, 1] as [number, number, number],
  origin: [0, 0, 0] as [number, number, number],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as [[number, number, number], [number, number, number], [number, number, number]],
};

/** A view whose canvas pixel (x, y) is world (x, y, 0) mm. */
function view(element: HTMLDivElement): ShapeView {
  return {
    name: "axial",
    viewport: {
      element,
      canvasToWorld: ([x, y]: [number, number]) => [x, y, 0],
      worldToCanvas: ([x, y]: [number, number, number]) => [x, y],
      getCamera: () => ({ viewPlaneNormal: [0, 0, 1] }),
    },
    image: () => null,
    half: () => 0.5,
    patient: true,
  } as unknown as ShapeView;
}

function pointer(type: string, x: number, y: number, button: number): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

describe("LabelmapOverlay", () => {
  it("commits a cancelled stroke: what it painted is kept and recorded", () => {
    const labelmap = Labelmap.empty(geometry, 1);
    const strokes: { key: string; diff: LabelmapDiff }[] = [];
    const layer: LabelmapLayer = {
      labelmaps: [
        {
          key: "mine",
          seriesId: "s",
          labelmap,
          segments: [{ value: 1, color: "#E5484D", label: "Core" }],
          editable: true,
          own: true,
        },
      ],
      tool: {
        key: "mine",
        value: 1,
        color: "#E5484D",
        label: "Core",
        mode: "brush",
        size: 1,
        range: {},
      },
      geometry: () => {},
      stroke: (key, diff) => strokes.push({ key, diff }),
      disarm: () => {},
    };
    const element = document.createElement("div");
    document.body.append(element);
    render(
      <LabelmapLayerContext.Provider value={layer}>
        <LabelmapOverlay view={view(element)} seriesId="s" sample={null} />
      </LabelmapLayerContext.Provider>,
    );
    act(() => {
      element.dispatchEvent(pointer("pointerdown", 2, 3, 0));
      element.dispatchEvent(pointer("pointermove", 4, 3, -1));
    });
    expect(labelmap.voxels[2 + 8 * 3]).toBe(1);
    // A touch the browser takes over, a pen leaving: `pointercancel`, whose button is -1.
    act(() => {
      element.dispatchEvent(pointer("pointercancel", 4, 3, -1));
    });
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.key).toBe("mine");
    expect(labelmap.voxels[4 + 8 * 3]).toBe(1);
  });
});
