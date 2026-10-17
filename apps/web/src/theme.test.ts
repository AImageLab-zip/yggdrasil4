import { afterEach, describe, expect, test, vi } from "vitest";
import { applyTheme, chooseTheme, storedTheme } from "./theme.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("theme", () => {
  test("follows the system until light or dark is chosen", () => {
    expect(storedTheme()).toBe("system");
    applyTheme();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    chooseTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(storedTheme()).toBe("dark");
    chooseTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    chooseTheme("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("ygg-theme")).toBeNull();
  });

  test("an unknown or unreadable stored value is the system's", () => {
    localStorage.setItem("ygg-theme", "sepia");
    expect(storedTheme()).toBe("system");
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(storedTheme()).toBe("system");
    chooseTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});
