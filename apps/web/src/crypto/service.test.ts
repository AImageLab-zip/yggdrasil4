// @vitest-environment node
import "fake-indexeddb/auto";
import { ready, uuidv7, verifyBundleUpdate } from "@yggdrasil/crypto";
import {
  type Endpoint,
  expose,
  type Remote,
  RpcError,
  transfer,
  wrap,
} from "@yggdrasil/plugin-api/rpc";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { getDeviceKey } from "./deviceKeys.ts";
import { createKeyService, type KeyService, type StoredBundle } from "./service.ts";

// The service runs behind the RPC layer over a MessageChannel, as it does in the worker.

const channels: MessagePort[] = [];

afterEach(() => {
  for (const port of channels.splice(0)) port.close();
});

function connect<H extends Record<string, (...args: never[]) => unknown>>(handlers: H): Remote<H> {
  const { port1, port2 } = new MessageChannel();
  channels.push(port1, port2);
  expose(handlers, port1 as unknown as Endpoint, ready());
  return wrap<H>(port2 as unknown as Endpoint);
}

/** A fresh worker: a new service, so nothing is in memory; IndexedDB is shared. */
function worker(): Remote<KeyService> {
  return connect(createKeyService());
}

function prf(): { credentialId: Uint8Array; output: Uint8Array } {
  return {
    credentialId: crypto.getRandomValues(new Uint8Array(16)),
    output: crypto.getRandomValues(new Uint8Array(32)),
  };
}

async function rejection(promise: Promise<unknown>): Promise<RpcError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RpcError);
  return error as RpcError;
}

beforeAll(ready);

describe("rpc", () => {
  it("returns results and rejects with the thrower's code", async () => {
    const remote = connect({
      add: (a: number, b: number) => a + b,
      bytes: async () => new Uint8Array([1, 2, 3]),
      fail: () => {
        throw new RpcError("locked", "nope");
      },
      crash: () => {
        throw new TypeError("plain");
      },
    });
    expect(await remote.add(2, 3)).toBe(5);
    expect(await remote.bytes()).toEqual(new Uint8Array([1, 2, 3]));
    const failed = await rejection(remote.fail());
    expect([failed.code, failed.message]).toEqual(["locked", "nope"]);
    const crashed = await rejection(remote.crash());
    expect([crashed.code, crashed.name]).toEqual(["internal", "TypeError"]);
  });

  it("rejects unknown methods and inherited properties", async () => {
    const remote = connect({ ok: () => true }) as unknown as Remote<{
      missing(): void;
      toString(): string;
    }>;
    expect((await rejection(remote.missing())).code).toBe("unknown-method");
    expect((await rejection(remote.toString())).code).toBe("unknown-method");
  });

  it("transfers marked buffers instead of copying them", async () => {
    const remote = connect({ length: (bytes: Uint8Array) => bytes.length });
    const bytes = new Uint8Array(32);
    expect(await remote.length(transfer(bytes, [bytes.buffer]))).toBe(32);
    expect(bytes.byteLength).toBe(0);
  });

  it("keeps concurrent calls apart", async () => {
    const remote = connect({
      echo: async (value: number) => {
        await new Promise((resolve) => setTimeout(resolve, value));
        return value;
      },
    });
    expect(await Promise.all([remote.echo(20), remote.echo(1), remote.echo(10)])).toEqual([
      20, 1, 10,
    ]);
  });
});

describe("key service", () => {
  it("sets up an identity with passkey, device and recovery slots", async () => {
    const keys = worker();
    const userId = uuidv7();
    const code = await keys.startSetup(userId);
    expect(code.split(" ")).toHaveLength(24);
    expect(await keys.startSetup(userId)).toBe(code);

    const passkey = prf();
    await keys.stashPasskeyOutput(passkey.credentialId, passkey.output);
    expect(await keys.stashedPasskey()).toEqual(passkey.credentialId);
    const bundle = await keys.finishSetup({ trustDevice: true, recovery: true });

    expect(bundle.slots.map((s) => s.kind)).toEqual(["passkey-prf", "recovery", "device"]);
    expect(bundle.slots[0]?.credentialId).toEqual(passkey.credentialId);
    expect(await keys.stashedPasskey()).toBeNull();
    const status = await keys.status();
    expect(status).toMatchObject({ unlocked: true, userId });
    expect(status.unlocked && status.x25519).toEqual(bundle.x25519);
    expect(await keys.deviceSlot(userId)).toBe(bundle.slots[2]?.id);
    // The device key in IndexedDB cannot be exported.
    expect((await getDeviceKey(userId))?.key.extractable).toBe(false);
  });

  it("requires the recovery code without a passkey", async () => {
    const keys = worker();
    await keys.startSetup(uuidv7());
    expect((await rejection(keys.finishSetup({ trustDevice: true, recovery: false }))).code).toBe(
      "recovery-required",
    );
    const bundle = await keys.finishSetup({ trustDevice: false, recovery: true });
    expect(bundle.slots.map((s) => s.kind)).toEqual(["recovery"]);
  });

  describe("with a bundle", () => {
    let userId: string;
    let code: string;
    let passkey: { credentialId: Uint8Array; output: Uint8Array };
    let bundle: StoredBundle;

    beforeAll(async () => {
      const keys = worker();
      userId = uuidv7();
      code = await keys.startSetup(userId);
      passkey = prf();
      await keys.stashPasskeyOutput(passkey.credentialId, passkey.output.slice());
      bundle = await keys.finishSetup({ trustDevice: true, recovery: true });
      await keys.lock();
    });

    it("unlocks a fresh worker with the device key", async () => {
      const keys = worker();
      expect(await keys.status()).toEqual({ unlocked: false });
      expect(await keys.unlock(bundle, { kind: "device" })).toMatchObject({ unlocked: true });
    });

    it("keeps the device key when its slot fails to open", async () => {
      // M1: a replaced bundle must not make the browser delete its own device key.
      const record = await getDeviceKey(userId);
      const tampered: StoredBundle = {
        ...bundle,
        slots: bundle.slots.map((slot) =>
          slot.id === record?.slotId
            ? { ...slot, wrapped: slot.wrapped.map((byte, i) => (i === 20 ? byte ^ 1 : byte)) }
            : slot,
        ),
      };
      const keys = worker();
      expect((await rejection(keys.unlock(tampered, { kind: "device" }))).code).toBe(
        "authentication-failed",
      );
      expect((await getDeviceKey(userId))?.slotId).toBe(record?.slotId);
      expect(await keys.unlock(bundle, { kind: "device" })).toMatchObject({ unlocked: true });
    });

    it("unlocks with the recovery code, in any case and spacing", async () => {
      const keys = worker();
      const typed = `  ${code.toUpperCase().replaceAll(" ", "\n ")} `;
      expect(await keys.unlock(bundle, { kind: "recovery", code: typed })).toMatchObject({
        unlocked: true,
        userId,
      });
    });

    it("rejects a wrong or invalid recovery code", async () => {
      const keys = worker();
      const other = await connect(createKeyService()).startSetup(uuidv7());
      expect((await rejection(keys.unlock(bundle, { kind: "recovery", code: other }))).code).toBe(
        "authentication-failed",
      );
      const words = code.split(" ");
      const swapped = [words[1], words[0], ...words.slice(2)].join(" ");
      expect(
        (await rejection(keys.unlock(bundle, { kind: "recovery", code: swapped }))).code,
      ).toMatch(/^(invalid-argument|authentication-failed)$/);
      expect(
        (await rejection(keys.unlock(bundle, { kind: "recovery", code: "word ".repeat(24) }))).code,
      ).toBe("invalid-argument");
      expect(await keys.status()).toEqual({ unlocked: false });
    });

    it("unlocks with a handed-over passkey output, once", async () => {
      const keys = worker();
      expect((await rejection(keys.unlock(bundle, { kind: "passkey" }))).code).toBe(
        "no-passkey-output",
      );
      const output = passkey.output.slice();
      await keys.stashPasskeyOutput(passkey.credentialId, transfer(output, [output.buffer]));
      expect(output.byteLength).toBe(0);
      expect(await keys.unlock(bundle, { kind: "passkey" })).toMatchObject({ unlocked: true });
      expect(await keys.stashedPasskey()).toBeNull();

      const stranger = prf();
      await keys.stashPasskeyOutput(stranger.credentialId, stranger.output);
      expect((await rejection(keys.unlock(bundle, { kind: "passkey" }))).code).toBe(
        "no-matching-slot",
      );
    });

    it("refuses key operations after lock", async () => {
      const keys = worker();
      await keys.unlock(bundle, { kind: "device" });
      expect((await keys.newRecoveryCode(bundle)).code.split(" ")).toHaveLength(24);
      await keys.lock();
      expect(await keys.status()).toEqual({ unlocked: false });
      expect((await rejection(keys.newRecoveryCode(bundle))).code).toBe("locked");
      expect((await rejection(keys.trustDevice(bundle))).code).toBe("locked");
    });

    it("refuses another identity's bundle", async () => {
      const keys = worker();
      await keys.startSetup(uuidv7());
      const other = await keys.finishSetup({ trustDevice: false, recovery: true });
      await keys.unlock(bundle, { kind: "device" });
      expect((await rejection(keys.trustDevice(other))).code).toBe("wrong-bundle");
    });

    it("replaces the recovery code, the device key and a passkey slot", async () => {
      const keys = worker();
      await keys.unlock(bundle, { kind: "device" });
      const { code: next, bundle: recoded } = await keys.newRecoveryCode(bundle);
      expect(recoded.slots.filter((s) => s.kind === "recovery")).toHaveLength(1);
      expect(
        recoded.slots.some((s) => bundle.slots.some((t) => t.id === s.id && t.kind === "recovery")),
      ).toBe(false);

      const again = prf();
      await keys.stashPasskeyOutput(passkey.credentialId, again.output);
      const repasskeyed = await keys.addPasskey(recoded);
      expect(repasskeyed.slots.filter((s) => s.kind === "passkey-prf")).toHaveLength(1);

      const trusted = await keys.trustDevice(repasskeyed);
      const devices = trusted.slots.filter((s) => s.kind === "device");
      expect(devices).toHaveLength(1);
      expect(await keys.deviceSlot(userId)).toBe(devices[0]?.id);

      // The old bundle's device slot no longer matches this browser's key.
      const fresh = worker();
      expect((await rejection(fresh.unlock(bundle, { kind: "device" }))).code).toBe(
        "no-device-key",
      );
      expect(await fresh.unlock(trusted, { kind: "recovery", code: next })).toMatchObject({
        unlocked: true,
      });
      expect(await worker().unlock(trusted, { kind: "device" })).toMatchObject({ unlocked: true });
      bundle = trusted;
      code = next;
    });

    it("signs bundle changes of its own identity only (specs/ygg1 §11.5)", async () => {
      const keys = worker();
      await keys.unlock(bundle, { kind: "device" });
      const { bundle: next } = await keys.newRecoveryCode(bundle);
      const asKeys = (b: StoredBundle) => ({
        userId: b.userId,
        x25519: b.x25519,
        ed25519: b.ed25519,
        bundle: b.sealed,
        slots: b.slots.map((slot) => ({ ...slot, credentialId: slot.credentialId ?? null })),
      });
      const signature = await keys.signBundleChange(bundle, next);
      await verifyBundleUpdate(bundle.ed25519, asKeys(bundle), asKeys(next), signature);

      // Junk under the same public keys, or another identity's bundle, is never signed.
      const junk = { ...next, sealed: crypto.getRandomValues(new Uint8Array(next.sealed.length)) };
      expect((await rejection(keys.signBundleChange(bundle, junk))).code).toMatch(
        /^(malformed|authentication-failed)$/,
      );
      const other = worker();
      await other.startSetup(uuidv7());
      const stranger = await other.finishSetup({ trustDevice: false, recovery: true });
      expect((await rejection(keys.signBundleChange(stranger, next))).code).toBe("wrong-bundle");
      expect((await rejection(keys.signBundleChange(bundle, stranger))).code).toBe("wrong-bundle");
      await keys.lock();
      expect((await rejection(keys.signBundleChange(bundle, next))).code).toBe("locked");
    });

    it("forgets this browser's device key", async () => {
      const keys = worker();
      await keys.forgetDevice(userId);
      expect(await keys.deviceSlot(userId)).toBeNull();
      expect((await rejection(keys.unlock(bundle, { kind: "device" }))).code).toBe("no-device-key");
    });
  });
});
