import { describe, expect, it } from "vitest";
import { firstOfIdentity } from "../src/layout.ts";

describe("firstOfIdentity", () => {
  it("keeps one asset of byte-identical files, and none of unknown ones", () => {
    expect(firstOfIdentity(["a", "b", "a", undefined, "b", "c"])).toEqual([
      true,
      true,
      false,
      false,
      false,
      true,
    ]);
    expect(firstOfIdentity([])).toEqual([]);
  });
});
