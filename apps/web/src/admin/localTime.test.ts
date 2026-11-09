import { describe, expect, it } from "vitest";
import { fromLocalInput, roundedAhead, toLocalInput } from "./localTime.ts";

describe("datetime-local values", () => {
  it("round-trip in local time", () => {
    const at = new Date(2026, 10, 7, 8, 5);
    expect(toLocalInput(at)).toBe("2026-11-07T08:05");
    expect(fromLocalInput("2026-11-07T08:05")).toEqual(at);
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("2026-11-07")).toBeNull();
  });

  it("default to a round time ahead", () => {
    expect(roundedAhead(new Date(2026, 10, 7, 18, 2, 30), 30)).toEqual(
      new Date(2026, 10, 7, 18, 35),
    );
    expect(roundedAhead(new Date(2026, 10, 7, 18, 0), 30)).toEqual(new Date(2026, 10, 7, 18, 30));
  });
});
