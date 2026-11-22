// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { Selector } from "@yggdrasil/specs";
import {
  type ShapeLayer,
  ShapeLayerContext,
  type ShapeSketch,
  ShellContext,
  type ShellContextValue,
} from "@yggdrasil/viewer-shell";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Drafts, ShapeOverlay, type ShapeView } from "../src/ShapeOverlay.tsx";

vi.mock("@cornerstonejs/core", () => ({
  Enums: { Events: { CAMERA_MODIFIED: "camera-modified", IMAGE_RENDERED: "image-rendered" } },
}));

afterEach(cleanup);

/** A view whose canvas pixel (x, y) is world (x, y, 0) mm. */
function view(element: HTMLDivElement): ShapeView {
  return {
    name: "axial",
    viewport: {
      element,
      canvasToWorld: ([x, y]: [number, number]) => [x, y, 0],
      worldToCanvas: ([x, y]: [number, number, number]) => [x, y],
      getCamera: () => ({ focalPoint: [0, 0, 0], viewPlaneNormal: [0, 0, 1] }),
    },
    image: () => null,
    half: () => 0.5,
    patient: true,
  } as unknown as ShapeView;
}

function pointer(type: string, x: number, y: number, button = 0): Event {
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

const series = { kind: "series" as const, id: "s" };

function layerWith(change: Partial<ShapeLayer>): ShapeLayer {
  return {
    shapes: [],
    tool: null,
    series: "s",
    selected: null,
    select: () => {},
    sketches: [],
    sketch: () => {},
    add: () => {},
    change: () => {},
    cut: () => {},
    remove: () => {},
    disarm: () => {},
    ...change,
  };
}

function mount(layer: ShapeLayer) {
  const element = document.createElement("div");
  document.body.append(element);
  const result = render(
    <IntlProvider locale="en">
      <ShapeLayerContext.Provider value={layer}>
        <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={new Drafts()} />
      </ShapeLayerContext.Provider>
    </IntlProvider>,
  );
  return { element, ...result };
}

const polygonTool = {
  taskId: "outline",
  geometry: "Polygon" as const,
  kind: "polygon" as const,
  level: "series" as const,
  labelId: "lesion",
  color: "#0091FF",
  label: "Lesion",
};

describe("ShapeOverlay, shapes in progress", () => {
  it("hands each polygon vertex to the workspace as the shape in progress", () => {
    const sketch = vi.fn();
    const { element } = mount(layerWith({ tool: polygonTool, sketch }));
    act(() => element.dispatchEvent(pointer("pointerdown", 2, 3)));
    expect(sketch).toHaveBeenLastCalledWith(series, "Polygon", [[2, 3, 0]]);
  });

  it("draws a shape in progress the workspace holds, and continues it once its tool is armed", () => {
    const sketch = vi.fn();
    const kept: ShapeSketch = {
      key: "k",
      taskId: "outline",
      target: series,
      geometry: "Polygon",
      points: [
        [1, 1, 0],
        [9, 1, 0],
      ],
      color: "#0091FF",
      label: "Lesion",
    };
    const { element, container, rerender } = mount(layerWith({ sketches: [kept], sketch }));
    const drawn = container.querySelector('[data-guide="shape-sketch"]');
    expect(drawn?.getAttribute("data-task")).toBe("outline");
    expect(drawn?.getAttribute("data-points")).toBe("1,1 9,1");
    rerender(
      <IntlProvider locale="en">
        <ShapeLayerContext.Provider
          value={layerWith({ sketches: [kept], sketch, tool: polygonTool })}
        >
          <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={new Drafts()} />
        </ShapeLayerContext.Provider>
      </IntlProvider>,
    );
    act(() => element.dispatchEvent(pointer("pointerdown", 5, 8)));
    expect(sketch).toHaveBeenLastCalledWith(series, "Polygon", [
      [1, 1, 0],
      [9, 1, 0],
      [5, 8, 0],
    ]);
  });
});

describe("ShapeOverlay, edits in progress", () => {
  const point: Selector = {
    space: "patient-LPS",
    frameOfReference: "series",
    geometry: { type: "Point", coordinates: [2, 3, 0] },
  } as Selector;
  const shape = {
    key: "p",
    taskId: "landmarks",
    target: series,
    selector: point,
    color: "#E5484D",
    label: "Spine",
    editable: true,
    own: true,
  };

  const drag = (container: HTMLElement) => {
    const circle = container.querySelector('[data-guide="shape"] circle') as Element;
    const svg = container.querySelector('[data-guide="shape-overlay"]') as Element;
    act(() => circle.dispatchEvent(pointer("pointerdown", 2, 3)));
    act(() => svg.dispatchEvent(pointer("pointermove", 12, 3)));
    return svg;
  };

  it("keeps a move whose pointer is cancelled", () => {
    const change = vi.fn();
    const { container } = mount(layerWith({ shapes: [shape], change }));
    const svg = drag(container);
    act(() => svg.dispatchEvent(pointer("pointercancel", 12, 3, -1)));
    expect(change).toHaveBeenCalledTimes(1);
    const [key, selector] = change.mock.calls[0] ?? [];
    expect(key).toBe("p");
    const moved = (selector as Selector).geometry as { coordinates?: number[] } | undefined;
    expect(moved?.coordinates).toEqual([12, 3, 0]);
  });

  it("keeps a move in progress when the page is hidden", () => {
    const change = vi.fn();
    const { container } = mount(layerWith({ shapes: [shape], change }));
    drag(container);
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("hands a wheel over a shape to the viewport's element, which may cancel it", () => {
    const { element, container } = mount(layerWith({ shapes: [shape] }));
    const heard: WheelEvent[] = [];
    element.addEventListener("wheel", (event) => {
      heard.push(event);
      event.preventDefault();
    });
    const circle = container.querySelector('[data-guide="shape"] circle') as Element;
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 100,
      clientX: 2,
      clientY: 3,
      ctrlKey: true,
    });
    act(() => circle.dispatchEvent(wheel));
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ deltaY: 100, clientX: 2, clientY: 3, ctrlKey: true });
    expect(wheel.defaultPrevented).toBe(true);
  });
});

describe("ShapeOverlay, edits without dragging", () => {
  const box: Selector = {
    space: "patient-LPS",
    frameOfReference: "series",
    geometry: { type: "Box", min: [10, 10, 0], max: [20, 30, 0] },
  } as Selector;
  const square: Selector = {
    space: "patient-LPS",
    frameOfReference: "series",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 0],
          [40, 0, 0],
          [40, 40, 0],
          [0, 40, 0],
          [0, 0, 0],
        ],
      ],
    },
  } as Selector;
  const shapeOf = (key: string, selector: Selector) => ({
    key,
    taskId: "t",
    target: series,
    selector,
    color: "#0091FF",
    label: "Lesion",
    editable: true,
    own: true,
  });
  const click = (target: Element, x: number, y: number) => {
    act(() => target.dispatchEvent(pointer("pointerdown", x, y)));
    const svg = target.closest('[data-guide="shape-overlay"]') ?? target;
    act(() => svg.dispatchEvent(pointer("pointerup", x, y)));
  };
  const geometryOf = (call: unknown[] | undefined) => (call?.[1] as Selector | undefined)?.geometry;

  function mountWith(layer: ShapeLayer, drafts = new Drafts()) {
    const element = document.createElement("div");
    document.body.append(element);
    const result = render(
      <IntlProvider locale="en">
        <ShapeLayerContext.Provider value={layer}>
          <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={drafts} />
        </ShapeLayerContext.Provider>
      </IntlProvider>,
    );
    return { element, drafts, ...result };
  }

  it("moves a box by its centre handle: a click picks it, the next click puts it", () => {
    const change = vi.fn();
    const { element, container } = mountWith(
      layerWith({ shapes: [shapeOf("b", box)], selected: "b", change }),
    );
    const centre = container.querySelector('[data-guide="shape-centre"]') as Element;
    click(centre, 15, 20);
    expect(container.querySelector('[data-guide="shape"]')?.getAttribute("data-picked")).toBe(
      "centre",
    );
    expect(change).not.toHaveBeenCalled();
    act(() => element.dispatchEvent(pointer("pointerdown", 50, 60)));
    expect(change).toHaveBeenCalledTimes(1);
    expect(geometryOf(change.mock.calls[0])).toEqual({
      type: "Box",
      min: [45, 50, 0],
      max: [55, 70, 0],
    });
  });

  it("moves one corner by two clicks, and a second click on the handle drops it", () => {
    const change = vi.fn();
    const { element, container } = mountWith(
      layerWith({ shapes: [shapeOf("b", box)], selected: "b", change }),
    );
    const corner = () => container.querySelectorAll('[data-guide="shape-handle"]')[2] as Element;
    click(corner(), 20, 30);
    click(corner(), 20, 30);
    expect(container.querySelector('[data-picked="true"]')).toBeNull();
    click(corner(), 20, 30);
    act(() => element.dispatchEvent(pointer("pointerdown", 25, 35)));
    expect(geometryOf(change.mock.calls[0])).toEqual({
      type: "Box",
      min: [10, 10, 0],
      max: [25, 35, 0],
    });
  });

  it("makes the selected shape's handles focusable buttons, and the focus follows the pick", () => {
    const change = vi.fn();
    const { container, drafts } = mountWith(
      layerWith({ shapes: [shapeOf("b", box)], selected: "b", change }),
    );
    const svg = container.querySelector('[data-guide="shape-overlay"]') as SVGSVGElement;
    expect(svg.getAttribute("aria-hidden")).toBeNull();
    expect(container.querySelector('[data-guide="shapes-on-view"]')?.textContent).toBe(
      "1 shape: Lesion",
    );
    const handles = [...container.querySelectorAll<SVGElement>('[role="button"]')];
    expect(handles.map((handle) => handle.getAttribute("aria-label"))).toEqual([
      "Point 1 of Lesion",
      "Point 2 of Lesion",
      "Point 3 of Lesion",
      "Point 4 of Lesion",
      "Centre of Lesion",
    ]);
    expect(handles.every((handle) => handle.getAttribute("tabindex") === "0")).toBe(true);
    // Reaching a corner from the keyboard picks it; the arrows then move it alone.
    act(() => handles[1]?.focus());
    expect(handles[1]?.getAttribute("aria-pressed")).toBe("true");
    act(() => drafts.editor()?.nudge(1, 0));
    expect(geometryOf(change.mock.calls[0])).toEqual({
      type: "Box",
      min: [10, 10, 0],
      max: [21, 30, 0],
    });
    // `.` picks the next handle, which takes the focus.
    act(() => drafts.editor()?.cycle(1));
    const third = container.querySelector('[data-handle="2"]');
    expect(document.activeElement).toBe(third);
  });

  it("hides shapes that are not selected from screen readers, but says they are there", () => {
    const { container } = mountWith(layerWith({ shapes: [shapeOf("b", box)], selected: null }));
    const svg = container.querySelector('[data-guide="shape-overlay"]') as SVGSVGElement;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector('[role="button"]')).toBeNull();
    expect(container.querySelector('[data-guide="shapes-on-view"]')).not.toBeNull();
  });

  it("nudges the selected shape with the keys, and reports that it can", () => {
    const change = vi.fn();
    const { drafts } = mountWith(layerWith({ shapes: [shapeOf("b", box)], selected: "b", change }));
    expect(drafts.isEditing()).toBe(true);
    act(() => drafts.editor()?.nudge(0, -10));
    expect(geometryOf(change.mock.calls[0])).toEqual({
      type: "Box",
      min: [10, 0, 0],
      max: [20, 20, 0],
    });
    // Picking a corner with the keys nudges it alone.
    act(() => drafts.editor()?.cycle(1));
    act(() => drafts.editor()?.nudge(1, 0));
    expect(geometryOf(change.mock.calls[1])).toEqual({
      type: "Box",
      min: [11, 10, 0],
      max: [20, 30, 0],
    });
  });

  it("lets a stroke of another tool (a brush) pass over shapes", () => {
    const layer = layerWith({ shapes: [shapeOf("b", box)], selected: "b" });
    const element = document.createElement("div");
    document.body.append(element);
    const shell = { annotationTool: { disarm: () => {} } } as unknown as ShellContextValue;
    const { container } = render(
      <IntlProvider locale="en">
        <ShellContext.Provider value={shell}>
          <ShapeLayerContext.Provider value={layer}>
            <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={new Drafts()} />
          </ShapeLayerContext.Provider>
        </ShellContext.Provider>
      </IntlProvider>,
    );
    const shape = container.querySelector('[data-guide="shape"]');
    expect(shape).not.toBeNull();
    const parts = [...(shape?.querySelectorAll<SVGElement>("[style]") ?? [])];
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every((part) => part.style.pointerEvents === "none")).toBe(true);
  });

  it("does not edit with a tool armed: the arrows stay the viewer's", () => {
    const { drafts } = mountWith(
      layerWith({ shapes: [shapeOf("b", box)], selected: "b", tool: polygonTool }),
    );
    expect(drafts.isEditing()).toBe(false);
  });

  it("removes a picked polygon vertex, never below three", () => {
    const change = vi.fn();
    const triangle: Selector = {
      ...square,
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0, 0],
            [40, 0, 0],
            [0, 40, 0],
            [0, 0, 0],
          ],
        ],
      },
    } as Selector;
    const { drafts } = mountWith(
      layerWith({ shapes: [shapeOf("q", square), shapeOf("t", triangle)], selected: "q", change }),
    );
    act(() => drafts.editor()?.cycle(1));
    act(() => drafts.editor()?.cycle(1));
    expect(drafts.picker()?.removePicked()).toBe(true);
    expect(geometryOf(change.mock.calls[0])).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 0],
          [40, 40, 0],
          [0, 40, 0],
          [0, 0, 0],
        ],
      ],
    });
  });

  it("cuts a hole with the hole tool, and refuses one outside the polygon", () => {
    const cut = vi.fn();
    const sketch = vi.fn();
    const holeTool = { ...polygonTool, taskId: "t", hole: "q" };
    const kept = (points: [number, number, number][]): ShapeSketch => ({
      key: "h",
      taskId: "t",
      target: series,
      geometry: "Polygon",
      points,
      color: "#0091FF",
      label: "Lesion",
      hole: "q",
    });
    const layer = (points: [number, number, number][]) =>
      layerWith({
        shapes: [shapeOf("q", square)],
        selected: "q",
        tool: holeTool,
        sketches: [kept(points)],
        sketch,
        cut,
      });
    const { element, drafts, container, rerender } = mountWith(
      layer([
        [50, 50, 0],
        [60, 50, 0],
        [55, 60, 0],
      ]),
    );
    act(() => drafts.active()?.finish());
    expect(cut).not.toHaveBeenCalled();
    expect(container.querySelector('[data-guide="shape-hole-refused"]')).not.toBeNull();
    rerender(
      <IntlProvider locale="en">
        <ShapeLayerContext.Provider
          value={layer([
            [10, 10, 0],
            [20, 10, 0],
            [15, 20, 0],
          ])}
        >
          <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={drafts} />
        </ShapeLayerContext.Provider>
      </IntlProvider>,
    );
    act(() => drafts.active()?.finish());
    expect(cut).toHaveBeenCalledTimes(1);
    const rings = (geometryOf(cut.mock.calls[0]) as { coordinates: unknown[] }).coordinates;
    expect(rings).toHaveLength(2);
  });

  it("places the armed shape at the centre of the view", () => {
    const add = vi.fn();
    const disarm = vi.fn();
    const pointTool = { ...polygonTool, geometry: "Point" as const, kind: "point" as const };
    const element = document.createElement("div");
    Object.defineProperty(element, "clientWidth", { value: 200 });
    Object.defineProperty(element, "clientHeight", { value: 100 });
    document.body.append(element);
    const drafts = new Drafts();
    render(
      <IntlProvider locale="en">
        <ShapeLayerContext.Provider value={layerWith({ tool: pointTool, add, disarm })}>
          <ShapeOverlay view={view(element)} seriesId="s" assets={[]} drafts={drafts} />
        </ShapeLayerContext.Provider>
      </IntlProvider>,
    );
    act(() => {
      expect(drafts.place()).toBe(true);
    });
    expect(add).toHaveBeenCalledWith(
      series,
      {
        space: "patient-LPS",
        frameOfReference: "series",
        geometry: { type: "Point", coordinates: [100, 50, 0] },
      },
      undefined,
    );
    expect(disarm).toHaveBeenCalled();
  });
});
