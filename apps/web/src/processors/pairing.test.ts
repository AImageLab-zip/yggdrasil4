import { describe, expect, it } from "vitest";
import { enteredOf, type Pairing } from "./pairing.tsx";

const base: Pairing = {
  id: "p1",
  kind: "processor",
  status: "waiting",
  createdAt: "2026-11-21T10:00:00Z",
  expiresAt: "2026-11-21T10:15:00Z",
  descriptorBytes: null,
  publicKeys: null,
  processor: null,
};

describe("pairing codes", () => {
  it("fills the register dialog only once the program entered the code", () => {
    expect(enteredOf(base)).toBeNull();
    const keys = { x25519: "eA==", ed25519: "ZQ==" };
    const entered = enteredOf({
      ...base,
      status: "entered",
      descriptorBytes: btoa('{"id":"x"}'),
      publicKeys: keys,
    });
    expect(entered && new TextDecoder().decode(entered.bytes)).toBe('{"id":"x"}');
    expect(entered?.keys).toEqual(keys);
    // Registered already: nothing more to fill.
    expect(
      enteredOf({ ...base, status: "registered", descriptorBytes: "e30=", publicKeys: keys }),
    ).toBeNull();
  });
});
