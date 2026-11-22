import { afterEach, describe, expect, test } from "vitest";
import { clearGuideStates, readGuideState, writeGuideState } from "./store.ts";

afterEach(() => localStorage.clear());

describe("the guides' device copy", () => {
  test("sign-out forgets every account's copy, and nothing else", () => {
    writeGuideState("a", { seen: ["projects"] });
    writeGuideState("b", { seen: ["project.admin"] });
    localStorage.setItem("ygg.locale", "it");
    clearGuideStates();
    expect(readGuideState("a")).toEqual({ seen: [] });
    expect(readGuideState("b")).toEqual({ seen: [] });
    expect(localStorage.getItem("ygg.locale")).toBe("it");
  });
});
