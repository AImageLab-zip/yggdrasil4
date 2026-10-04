import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DeidError, importUidKey, remapUid } from "../src/index.ts";
import { SECRET, uidKey } from "./helpers.ts";

/** The mapping computed independently, with Node's HMAC. */
function expected(secret: Uint8Array, uid: string): string {
  const mac = createHmac("sha256", secret).update(uid, "utf8").digest();
  return `2.25.${BigInt(`0x${mac.subarray(0, 16).toString("hex")}`)}`;
}

describe("remapUid", () => {
  it("is 2.25 and the first 128 bits of HMAC-SHA256(secret, UID)", async () => {
    for (const uid of ["1.2.840.113619.2.55.3.604688119.971.1", "1.2.3", "2.25.1"]) {
      const mapped = await remapUid(uidKey, uid);
      expect(mapped).toBe(expected(SECRET, uid));
      expect(mapped).toMatch(/^2\.25\.(0|[1-9][0-9]{0,38})$/);
      expect(mapped.length).toBeLessThanOrEqual(64);
    }
  });

  it("maps a UID the same way on every run and import", async () => {
    const again = await importUidKey(new Uint8Array(SECRET));
    expect(await remapUid(again, "1.2.3.4")).toBe(await remapUid(uidKey, "1.2.3.4"));
  });

  it("depends on the project secret", async () => {
    const other = await importUidKey(new Uint8Array(32).fill(9));
    expect(await remapUid(other, "1.2.3.4")).not.toBe(await remapUid(uidKey, "1.2.3.4"));
  });

  it("ignores padding and keeps empty UIDs empty", async () => {
    expect(await remapUid(uidKey, "1.2.3.4\0")).toBe(await remapUid(uidKey, "1.2.3.4"));
    expect(await remapUid(uidKey, " 1.2.3.4 ")).toBe(await remapUid(uidKey, "1.2.3.4"));
    expect(await remapUid(uidKey, "")).toBe("");
  });

  it("needs a secret of at least 32 bytes", async () => {
    await expect(importUidKey(new Uint8Array(16))).rejects.toThrow(DeidError);
  });
});
