import { beforeAll, describe, expect, it } from "vitest";
import {
  openUnderDeviceKey,
  ready,
  sealUnderDeviceKey,
  uuidv7,
  type Ygg1Error,
} from "../src/index.ts";

const deviceKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

beforeAll(ready);

describe("device-key seals", () => {
  const context = { type: "index-cache", objectId: uuidv7() };
  const plaintext = new TextEncoder().encode("decrypted index");

  it("open under the same key and context only", async () => {
    const key = await deviceKey();
    const sealed = await sealUnderDeviceKey(key, plaintext, context);
    expect(sealed.length).toBe(plaintext.length + 29);
    expect([...(await openUnderDeviceKey(key, sealed, context))]).toEqual([...plaintext]);
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => "opened",
        (error: Ygg1Error) => error.code,
      );
    expect(await code(openUnderDeviceKey(await deviceKey(), sealed, context))).toBe(
      "authentication-failed",
    );
    const other = { type: "index-cache", objectId: uuidv7() };
    expect(await code(openUnderDeviceKey(key, sealed, other))).toBe("authentication-failed");
    expect(await code(openUnderDeviceKey(key, sealed.subarray(0, 28), context))).toBe("malformed");
    const extractable = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
      "encrypt",
    ]);
    expect(await code(sealUnderDeviceKey(extractable, plaintext, context))).toBe(
      "invalid-argument",
    );
  });
});
