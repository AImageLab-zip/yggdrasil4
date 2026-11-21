// Try again on a volume with failed slices requests only those (WSV-32).
import { cache, Enums, imageLoadPoolManager } from "@cornerstonejs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refetchMissing } from "../src/volumes.ts";

const FULL = Enums.ImageQualityStatus.FULL_RESOLUTION;

/** A loaded streaming volume of four slices whose second and fourth failed. */
function failedVolume() {
  const volume = {
    imageIds: ["a", "b", "c", "d"],
    cachedFrames: [FULL, undefined, FULL, undefined] as unknown[],
    framesProcessed: 4,
    loadStatus: { loaded: true, loading: false, callbacks: [] as (() => void)[] },
    getLoaderImageOptions: (imageId: string) => ({ imageId }),
    callLoadImage: vi.fn(async (_imageId: string, index: number) => {
      volume.cachedFrames[index] = FULL;
      volume.framesProcessed++;
      if (volume.framesProcessed === volume.imageIds.length) {
        volume.loadStatus.loaded = true;
        volume.loadStatus.loading = false;
        for (const callback of volume.loadStatus.callbacks) callback();
      }
    }),
  };
  return volume;
}

afterEach(() => vi.restoreAllMocks());

describe("refetchMissing", () => {
  it("requests the failed slices only and settles once they are in", async () => {
    const volume = failedVolume();
    vi.spyOn(cache, "getVolume").mockReturnValue(volume as never);
    const requests: (() => Promise<unknown>)[] = [];
    vi.spyOn(imageLoadPoolManager, "addRequest").mockImplementation((request) => {
      requests.push(request as () => Promise<unknown>);
    });
    const done = refetchMissing("v");
    expect(done).toBeDefined();
    expect(volume.loadStatus).toMatchObject({ loaded: false, loading: true });
    expect(requests).toHaveLength(2);
    await Promise.all(requests.map((request) => request()));
    await done;
    expect(volume.callLoadImage.mock.calls.map(([imageId, index]) => [imageId, index])).toEqual([
      ["b", 1],
      ["d", 3],
    ]);
    expect(volume.loadStatus.loaded).toBe(true);
  });

  it("does nothing while slices stream in or when none is missing", () => {
    const streaming = {
      ...failedVolume(),
      loadStatus: { loaded: false, loading: true, callbacks: [] },
    };
    vi.spyOn(cache, "getVolume").mockReturnValue(streaming as never);
    expect(refetchMissing("v")).toBeUndefined();
    const whole = { ...failedVolume(), cachedFrames: [FULL, FULL, FULL, FULL] };
    vi.spyOn(cache, "getVolume").mockReturnValue(whole as never);
    expect(refetchMissing("v")).toBeUndefined();
  });
});
