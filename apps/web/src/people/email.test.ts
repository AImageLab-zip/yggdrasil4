import { describe, expect, it } from "vitest";
import { normalizeEmail } from "./email.ts";

describe("normalizeEmail", () => {
  it("accepts plain addresses, trimmed and lower-cased", () => {
    expect(normalizeEmail(" Ada@Example.ORG ")).toBe("ada@example.org");
    expect(normalizeEmail("a.b+tag@mail.example.org")).toBe("a.b+tag@mail.example.org");
  });

  it("refuses what the server refuses", () => {
    for (const value of [
      "not-an-email",
      "bad@@x.org",
      "a@b",
      "a..b@example.org",
      ".a@example.org",
      "a@example.123",
      "a@-x.org",
      "Ada <ada@example.org>",
      `${"a".repeat(65)}@example.org`,
      `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.example.org`,
    ]) {
      expect(normalizeEmail(value), value).toBeNull();
    }
  });
});
