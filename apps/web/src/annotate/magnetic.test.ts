// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe("magnetic redraw", () => {
  it("is on until the reader turns it off, and remembered on the device", async () => {
    const first = await import("./magnetic.ts");
    expect(first.magneticRedraw()).toBe(true);
    first.setMagneticRedraw(false);
    expect(first.magneticRedraw()).toBe(false);
    expect(localStorage.getItem("ygg-polygon-magnetic")).toBe("off");
    vi.resetModules();
    const again = await import("./magnetic.ts");
    expect(again.magneticRedraw()).toBe(false);
    again.setMagneticRedraw(true);
    expect(localStorage.getItem("ygg-polygon-magnetic")).toBe("on");
  });
});
