import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type SlotUpload,
  type TransferApi,
  transferAssets,
  type UploadSource,
} from "../src/transfer.ts";

/** An API error as either client throws it: name, status, slug and per-member problems. */
class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly errors: { pointer: string; code: string }[] = [],
  ) {
    super(slug);
  }
}

function source(id: string, size: number): UploadSource & { reads: [number, number][] } {
  const reads: [number, number][] = [];
  return {
    slot: { id, size },
    reads,
    async read(start, end) {
      reads.push([start, end]);
      return new Uint8Array(end - start).fill(id.charCodeAt(0));
    },
  };
}

/** Storage that records each PUT and answers 200, or what `answer` says. */
function storage(answer: (url: string, attempt: number) => number = () => 200) {
  const puts: { url: string; bytes: number }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const attempt = puts.filter((p) => p.url === url).length;
    puts.push({ url, bytes: (init.body as Uint8Array).length });
    return new Response(null, { status: answer(url, attempt) });
  });
  return puts;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("transferAssets", () => {
  it("sends whole objects and parts, then completes each asset", async () => {
    const puts = storage();
    const completed: string[] = [];
    const uploads: Record<string, SlotUpload> = {
      a: { method: "put", url: "https://s/a", headers: { "x-amz-checksum-sha256": "x" } },
      b: {
        method: "multipart",
        partSize: 4,
        parts: [1, 2, 3].map((number) => ({ number, url: `https://s/b?part=${number}` })),
      },
    };
    const api: TransferApi<{ id: string; size: number }> = {
      slots: async (requests) =>
        requests.map(({ id }) => ({ id, upload: uploads[id] as SlotUpload })),
      complete: async (id) => completed.push(id),
    };
    const a = source("a", 5);
    const b = source("b", 10);
    const done: string[] = [];
    await transferAssets(api, [a, b], { onComplete: (id) => done.push(id) });
    expect(a.reads).toEqual([[0, 5]]);
    expect(b.reads.sort((x, y) => x[0] - y[0])).toEqual([
      [0, 4],
      [4, 8],
      [8, 10],
    ]);
    expect(puts.map((p) => p.bytes).sort()).toEqual([2, 4, 4, 5]);
    expect(completed.sort()).toEqual(["a", "b"]);
    expect(done.sort()).toEqual(["a", "b"]);
  });

  it("skips assets the server already holds and retries what storage refused", async () => {
    storage((url, attempt) => (url.endsWith("/c") && attempt === 0 ? 503 : 200));
    let calls = 0;
    const api: TransferApi<{ id: string; size: number }> = {
      slots: async (requests) => {
        calls++;
        if (calls === 1) {
          // `d` completed in an earlier attempt whose answer was lost.
          throw new ApiError(422, "validation", [
            { pointer: "/body/assets/1/id", code: "already-uploaded" },
          ]);
        }
        return requests.map(({ id }) => ({
          id,
          upload: { method: "put", url: `https://s/${id}`, headers: {} } as SlotUpload,
        }));
      },
      complete: async () => undefined,
    };
    const done: string[] = [];
    await transferAssets(api, [source("c", 3), source("d", 3)], {
      onComplete: (id) => done.push(id),
    });
    expect(done.sort()).toEqual(["c", "d"]);
  });

  it("uploads again an object the server refused at completion, then gives up", async () => {
    storage();
    let completions = 0;
    const api: TransferApi<{ id: string; size: number }> = {
      slots: async (requests) =>
        requests.map(({ id }) => ({
          id,
          upload: { method: "put", url: `https://s/${id}`, headers: {} } as SlotUpload,
        })),
      complete: async () => {
        completions++;
        throw new ApiError(422, "checksum-mismatch");
      },
    };
    const e = source("e", 2);
    await expect(transferAssets(api, [e])).rejects.toMatchObject({ slug: "checksum-mismatch" });
    expect(completions).toBe(3);
    expect(e.reads).toHaveLength(3);
  });
});
