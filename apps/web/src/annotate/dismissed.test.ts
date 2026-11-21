import { beforeEach, describe, expect, it } from "vitest";
import { dismissedProposals, setDismissed } from "./dismissed.ts";

describe("dismissed proposals", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the IDs on this device, and brings one back", () => {
    setDismissed("a", true);
    setDismissed("b", true);
    expect([...dismissedProposals()]).toEqual(["a", "b"]);
    setDismissed("a", false);
    expect([...dismissedProposals()]).toEqual(["b"]);
    expect(JSON.parse(localStorage.getItem("ygg-dismissed-proposals") ?? "[]")).toEqual(["b"]);
  });
});
