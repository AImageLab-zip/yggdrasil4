import { sha256 } from "@noble/hashes/sha2.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The loader's collaborators: the download-URL call, the crypto worker (here, "decrypting"
// strips each chunk's 16-byte tag) and the viewers it purges on lock.
const downloads = vi.fn();
vi.mock("../api/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.ts")>()),
  api: { POST: downloads },
}));
vi.mock("../crypto/keys.ts", () => ({
  KEYED: "keyed",
  onLock: () => undefined,
  keyWorker: () => ({
    decryptChunks: async (
      _project: string,
      _ref: unknown,
      _header: Uint8Array,
      _first: number,
      sealed: Uint8Array,
    ) => {
      const plain: number[] = [];
      for (let at = 0; at < sealed.length; at += CHUNK + TAG) {
        const end = Math.min(at + CHUNK, sealed.length - TAG);
        if (!sealed.subarray(end, end + TAG).every((byte) => byte === TAG_BYTE)) {
          throw new Error("a chunk failed its tag");
        }
        plain.push(...sealed.subarray(at, end));
      }
      return new Uint8Array(plain);
    },
  }),
}));
vi.mock("@yggdrasil/cornerstone", () => ({ purgeViewers: () => undefined }));

const { AssetIntegrityError, AssetLoader } = await import("./assets.ts");

const CHUNK = 65536;
const TAG = 16;
const HEADER = 37;
/** The stand-in's tag bytes: the stand-in worker refuses others, as the real one a forged chunk. */
const TAG_BYTE = 0xee;

/** A container of `plaintext` in this test's stand-in format: a header, then chunks + tags. */
function container(plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
  const parts: number[] = Array.from({ length: HEADER }, (_, i) => i);
  for (let at = 0; at === 0 || at < plaintext.length; at += CHUNK) {
    parts.push(...plaintext.subarray(at, at + CHUNK), ...new Uint8Array(TAG).fill(TAG_BYTE));
  }
  return new Uint8Array(parts);
}

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/** Storage holding `stored` for one asset, answering Range requests. */
function serve(stored: Uint8Array) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("Range") ?? "";
      requests.push(range);
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
      const body = stored.slice(Number(from), Number(to) + 1);
      return new Response(body, { status: 206 });
    }),
  );
  return requests;
}

function rowFor(recorded: Uint8Array) {
  return {
    id: "01a10000-0000-7000-8000-000000000001",
    size: recorded.length,
    sha256: base64(sha256(recorded)),
    chunkSize: CHUNK,
    encMeta: { enc: "", epoch: 1, keyMode: "derived" as const, sealedKey: null, revision: 0 },
  };
}

beforeEach(() => {
  downloads.mockImplementation(async (_path: string, { body }: { body: { ids: string[] } }) => ({
    data: {
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      downloads: body.ids.map((id) => ({ id, url: `https://storage.test/${id}` })),
    },
    response: new Response(null, { status: 200 }),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  downloads.mockReset();
});

describe("AssetLoader whole-asset reads", () => {
  const plaintext = Uint8Array.from({ length: CHUNK + 1000 }, (_, i) => (i * 7) % 251);

  it("checks the container's SHA-256 against the row once, and caches only range reads", async () => {
    const stored = container(plaintext);
    const requests = serve(stored);
    const row = rowFor(stored);
    const loader = new AssetLoader("project");

    expect(await loader.read(row)).toEqual(plaintext);
    // Whole reads are not cached: the next one fetches its chunks again, by range and
    // without the digest check.
    // The first whole read: one request for a container of one run, header included.
    expect(requests).toEqual([`bytes=0-${stored.length - 1}`]);
    const whole = requests.length;
    expect(await loader.read(row)).toEqual(plaintext);
    expect(requests.slice(whole)).toEqual([`bytes=${HEADER}-${stored.length - 1}`]);
    // Range reads are cached, and whole reads use what they cached.
    expect(await loader.read(row, 10, CHUNK + 20)).toEqual(plaintext.slice(10, CHUNK + 20));
    const ranged = requests.length;
    expect(await loader.read(row, 30, 40)).toEqual(plaintext.slice(30, 40));
    expect(await loader.read(row)).toEqual(plaintext);
    expect(requests.length).toBe(ranged);
  });

  it("rejects a downloaded object whose SHA-256 differs from the row", async () => {
    const recorded = container(plaintext);
    const stored = recorded.slice();
    stored[HEADER + 5] = (stored[HEADER + 5] ?? 0) ^ 1; // Same length, other bytes.
    serve(stored);
    const loader = new AssetLoader("project");
    const row = rowFor(recorded);

    await expect(loader.read(row)).rejects.toBeInstanceOf(AssetIntegrityError);
    // Nothing of it was cached: the next whole read checks again.
    await expect(loader.read(row)).rejects.toBeInstanceOf(AssetIntegrityError);
  });

  it("checks a container read in several runs, decrypting them as they arrive", async () => {
    const large = Uint8Array.from({ length: 5 * CHUNK + 123 }, (_, i) => (i * 13) % 253);
    const stored = container(large);
    const requests = serve(stored);
    const loader = new AssetLoader("project", { runChunks: 2 });

    expect(await loader.read(rowFor(stored))).toEqual(large);
    expect(requests).toHaveLength(4); // The header and three runs of at most two chunks.
  });

  it("reports a digest mismatch before a chunk's failed tag, and returns nothing", async () => {
    const recorded = container(plaintext);
    const stored = recorded.slice();
    stored[HEADER + CHUNK] = (stored[HEADER + CHUNK] ?? 0) ^ 1; // A tag byte storage altered.
    serve(stored);
    const loader = new AssetLoader("project", { runChunks: 1 });

    await expect(loader.read(rowFor(recorded))).rejects.toBeInstanceOf(AssetIntegrityError);
  });

  it("returns nothing when the digest matches but a chunk fails its tag", async () => {
    const stored = container(plaintext);
    stored[HEADER + CHUNK] = (stored[HEADER + CHUNK] ?? 0) ^ 1;
    serve(stored);
    const loader = new AssetLoader("project", { runChunks: 1 });

    await expect(loader.read(rowFor(stored))).rejects.toThrow("a chunk failed its tag");
  });
});

describe("AssetLoader download URLs", () => {
  it("asks for a series' URLs in one call, and reads then use them", async () => {
    const plaintext = Uint8Array.from({ length: 100 }, (_, i) => i);
    const stored = container(plaintext);
    serve(stored);
    const row = rowFor(stored);
    const loader = new AssetLoader("project");
    const others = Array.from({ length: 40 }, (_, i) => `01a10000-0000-7000-8000-0000000001${i}`);
    loader.presign([row.id, ...others]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(downloads).toHaveBeenCalledTimes(1);
    expect(await loader.read(row)).toEqual(plaintext);
    expect(downloads).toHaveBeenCalledTimes(1);
  });
});

describe("AssetLoader failed requests", () => {
  it("tries a lost or failed Range request again before giving up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const plaintext = Uint8Array.from({ length: 100 }, (_, i) => i);
      const stored = container(plaintext);
      let calls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          calls++;
          if (calls === 1) throw new TypeError("network error");
          if (calls === 2) return new Response(null, { status: 503 });
          const range = new Headers(init?.headers).get("Range") ?? "";
          const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
          return new Response(stored.slice(Number(from), Number(to) + 1), { status: 206 });
        }),
      );
      const reading = new AssetLoader("project").read(rowFor(stored));
      await vi.runAllTimersAsync();
      expect(await reading).toEqual(plaintext);
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
