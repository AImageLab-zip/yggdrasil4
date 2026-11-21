import { describe, expect, it } from "vitest";
import { readerNames } from "./members.ts";

describe("readerNames", () => {
  it("names members by profile name, else email, and tells shared names apart", () => {
    const names = readerNames([
      { userId: "a", givenName: "Ada", familyName: "Lovelace", email: "ada@x.org" },
      { userId: "b", givenName: null, familyName: null, email: "bruno@x.org" },
      { userId: "c", givenName: "Erika", familyName: "Tester", email: "e1@x.org" },
      { userId: "d", givenName: "Erika", familyName: "Tester", email: "e2@x.org" },
    ]);
    expect([...names.values()]).toEqual([
      "Ada Lovelace",
      "bruno@x.org",
      "Erika Tester (e1@x.org)",
      "Erika Tester (e2@x.org)",
    ]);
  });
});
