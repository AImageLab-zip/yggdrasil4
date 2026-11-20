import { describe, expect, it } from "vitest";
import { shortId } from "./AuditTable.tsx";
import { exportVerification } from "./data.ts";

describe("chain export", () => {
  it("reads the verification from the last line", () => {
    const text = `{"type":"head"}\n{"type":"event"}\n{"type":"end","events":51,"verified":true,"brokenAt":null}\n`;
    expect(exportVerification(text)).toEqual({ events: 51, verified: true, brokenAt: null });
    const broken = `{"type":"end","events":9,"verified":false,"brokenAt":4}`;
    expect(exportVerification(broken)).toEqual({ events: 9, verified: false, brokenAt: 4 });
  });

  it("says nothing for a text without an end record", () => {
    expect(exportVerification("")).toBeNull();
    expect(exportVerification('{"type":"event"}')).toBeNull();
    expect(exportVerification("not json")).toBeNull();
  });
});

describe("short IDs", () => {
  it("take the random end of a time-ordered UUID", () => {
    expect(shortId("01a1f394-0000-7000-8000-00000000abcd")).toBe("0000abcd");
    expect(shortId("01a1f394-0000-7000-8000-00000000abce")).not.toBe(
      shortId("01a1f394-0000-7000-8000-00000000abcd"),
    );
  });
});
