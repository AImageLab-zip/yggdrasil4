import { afterEach, describe, expect, it, vi } from "vitest";
import { failureCause } from "../src/failure.ts";

describe("failureCause", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the class from the error and what it wraps", () => {
    const refused = Object.assign(new Error("refused"), { status: 403 });
    // A missing object says nothing a reader can act on.
    expect(failureCause(Object.assign(new Error("gone"), { status: 404 }))).toBeUndefined();
    expect(failureCause(new Error("load", { cause: refused }))).toBe("access");
    expect(failureCause(new TypeError("Failed to fetch"))).toBe("connection");
    expect(failureCause(Object.assign(new Error("s3"), { status: 503 }))).toBe("connection");
    const decrypt = new DOMException("bad tag", "OperationError");
    expect(failureCause(new Error("frame", { cause: decrypt }))).toBe("damaged");
    expect(failureCause(new Error("?"))).toBeUndefined();
  });

  it("is the connection whenever the browser is offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(failureCause(new Error("?"))).toBe("connection");
  });
});
