import { describe, expect, test } from "vitest";
import { safeRedirect } from "./redirect.ts";

describe("safeRedirect", () => {
  test("keeps the app's own paths", () => {
    expect(safeRedirect("/")).toBe("/");
    expect(safeRedirect("/projects/abc/people?view=history#x")).toBe(
      "/projects/abc/people?view=history#x",
    );
  });

  test.each([
    "https://example.org/phish",
    "HTTPS://example.org/",
    " https://example.org/",
    '"https://example.org/"',
    "http://example.org/",
    "//example.org",
    "/\\example.org",
    "\\\\example.org",
    "/\t/example.org",
    "/\n/example.org",
    "javascript:alert(1)",
    "data:text/html,x",
    "example.org",
    "",
  ])("refuses %j", (value) => {
    expect(safeRedirect(value)).toBeUndefined();
  });

  test("refuses what is not a string", () => {
    expect(safeRedirect(undefined)).toBeUndefined();
    expect(safeRedirect(["/"])).toBeUndefined();
    expect(safeRedirect(42)).toBeUndefined();
  });
});
