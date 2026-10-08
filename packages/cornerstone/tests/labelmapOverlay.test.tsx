// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import {
  Labelmap,
  type LabelmapDiff,
  type LabelmapLayer,
  LabelmapLayerContext,
} from "@yggdrasil/viewer-shell";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageMasks, LabelmapOverlay, maskAlpha, maskPixels } from "../src/LabelmapOverlay.tsx";
import type { ShapeView } from "../src/ShapeOverlay.tsx";
import { pixelFrame } from "../src/shapes.ts";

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
      opacity: 0.55,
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

describe("2D masks over a stack view", () => {
  // A 4 × 3 picture shown at 2 CSS pixels per image pixel: canvas point (x, y) is world
  // (x / 2 − 0.5, y / 2 − 0.5), so pixel [0, 0] (centred on world 0) covers canvas [0, 2)².
  const at = (x: number, y: number): [number, number, number] => [x / 2 - 0.5, y / 2 - 0.5, 0];
  const grid = { ...geometry, dimensions: [4, 3, 1] as [number, number, number] };
  const labelmap = Labelmap.empty(grid, 2);
  labelmap.voxels[1 + 4 * 2] = 1; // pixel [1, 2]
  labelmap.voxels[3] = 2; // pixel [3, 0]
  const image = {
    assetId: "a1",
    frame: 0,
    pixels: pixelFrame([0, 0, 0], [1, 0, 0, 0, 1, 0], [1, 1]),
    size: [4, 3] as const,
  };
  const shown = {
    key: "k",
    seriesId: "s",
    assetId: "a1",
    labelmap,
    segments: [
      { value: 1, color: "#FF0000", label: "Lesion" },
      { value: 2, color: "#00FF00", label: "Bone" },
    ],
    editable: false,
    own: false,
  };

  it("draws each canvas pixel as the image pixel it falls on, at the layer's opacity", () => {
    const masks = imageMasks([shown], image);
    expect(masks).toHaveLength(1);
    const pixels = maskPixels(8, 6, at, masks, 1);
    const word = (x: number, y: number) => pixels[x + 8 * y] ?? 0;
    const alpha = maskAlpha(1, false);
    expect(alpha).toBe(204);
    // Pixel [1, 2]: canvas x 2–3, y 4–5, red.
    for (const [x, y] of [
      [2, 4],
      [3, 5],
      [2, 5],
    ] as const) {
      expect(word(x, y)).toBe(((alpha << 24) | 0xff) >>> 0);
    }
    // Pixel [3, 0]: green.
    expect(word(7, 0)).toBe(((alpha << 24) | 0xff00) >>> 0);
    expect(word(0, 0)).toBe(0);
    expect(word(1, 4)).toBe(0);
    expect(word(4, 4)).toBe(0);
    expect(word(2, 3)).toBe(0);
    // Opacity 0 draws nothing; the reader's own masks are drawn more opaque than others'.
    expect(maskPixels(8, 6, at, masks, 0).every((value) => value === 0)).toBe(true);
    expect(maskAlpha(0.55, true)).toBe(140);
    expect(maskAlpha(0.55, false)).toBeLessThan(140);
  });

  it("shows a mask only on its image and frame, and only on the image's pixel grid", () => {
    expect(imageMasks([shown], { ...image, assetId: "a2" })).toHaveLength(0);
    expect(imageMasks([shown], { ...image, frame: 1 })).toHaveLength(0);
    expect(imageMasks([shown], { ...image, size: [3, 4] })).toHaveLength(0);
    expect(imageMasks([{ ...shown, assetId: undefined }], image)).toHaveLength(0);
    expect(imageMasks([shown], null)).toHaveLength(0);
  });
});
