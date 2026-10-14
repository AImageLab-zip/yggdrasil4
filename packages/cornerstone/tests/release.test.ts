// @vitest-environment jsdom
/**
 * Part 10 buffers leave the metadata store once their frames are decoded (WP-69): the decoded
 * frames are the one copy of an open series, and a frame needed again (evicted from Cornerstone's
 * cache) reads its instance again from the source.
 */
import { getWebWorkerManager, imageLoader, init as initCore, metaData } from "@cornerstonejs/core";
import { init as initDicomLoader } from "@cornerstonejs/dicom-image-loader";
import { Enums as MetadataEnums } from "@cornerstonejs/metadata";
import { ctSeries, enhancedCt } from "@yggdrasil/scripts/synthetic";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  baseImageId,
  FrameLoadError,
  imageIdOf,
  quietFrameLoadErrors,
  registerSource,
  registerYggLoader,
  releaseAll,
  uncacheImage,
} from "../src/loader.ts";

const ASSET = "0192f0c4-0001-7a51-9b3e-5c2a1f0e0002";
const SIZE = 16;

const natural = (assetId: string) =>
  metaData.get(MetadataEnums.MetadataModules.NATURALIZED, baseImageId(assetId)) as
    | Record<string, unknown>
    | undefined;

describe("Part 10 release", () => {
  beforeAll(() => {
    const workers = getWebWorkerManager();
    // jsdom has no Worker: the decode task is answered here with the frame's samples.
    vi.spyOn(workers, "registerWorker").mockImplementation(() => undefined);
    vi.spyOn(workers, "executeTask").mockImplementation(
      async (_worker: string, _name: string, args: unknown) => {
        const { imageFrame, pixelData } = args as {
          imageFrame: Record<string, unknown>;
          pixelData: Uint8Array;
        };
        const samples = new Uint16Array(pixelData.slice().buffer);
        return { ...imageFrame, pixelData: samples, pixelDataLength: samples.length };
      },
    );
    initCore();
    initDicomLoader({ maxWebWorkers: 1 });
    registerYggLoader();
  });

  afterEach(() => releaseAll());

  it("drops an instance's pixel data once decoded, and reads it again when needed", async () => {
    const [file] = ctSeries("Doe^Jane", { size: SIZE, slices: 1 }).files;
    if (!file) throw new Error("no file");
    const read = vi.fn(async () => Uint8Array.from(file));
    registerSource(ASSET, { mediaType: "application/dicom", read });
    const imageId = imageIdOf({ assetId: ASSET });

    const first = await imageLoader.loadAndCacheImage(imageId);
    expect(first.getPixelData()).toHaveLength(SIZE * SIZE);
    expect(read).toHaveBeenCalledTimes(1);
    // The data set stays, without its pixels.
    expect(natural(ASSET)?.Rows).toBe(SIZE);
    expect(natural(ASSET)?.PixelData).toBeUndefined();

    // Evicted from the cache: loading again reads the instance again.
    uncacheImage(imageId);
    const again = await imageLoader.loadAndCacheImage(imageId);
    expect(read).toHaveBeenCalledTimes(2);
    expect([...again.getPixelData().subarray(0, 4)]).toEqual([
      ...first.getPixelData().subarray(0, 4),
    ]);
    expect(natural(ASSET)?.PixelData).toBeUndefined();
  });

  it("keeps a multi-frame instance's pixel data until each frame is decoded", async () => {
    const [file] = enhancedCt("Doe^Jane", { size: SIZE, slices: 3 }).files;
    if (!file) throw new Error("no file");
    const read = vi.fn(async () => Uint8Array.from(file));
    registerSource(ASSET, { mediaType: "application/dicom", read });
    for (const frame of [1, 2]) {
      await imageLoader.loadAndCacheImage(imageIdOf({ assetId: ASSET, frame }));
      expect(natural(ASSET)?.PixelData, `after frame ${frame}`).toBeDefined();
    }
    await imageLoader.loadAndCacheImage(imageIdOf({ assetId: ASSET, frame: 3 }));
    expect(natural(ASSET)?.PixelData).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("rejects a frame that fails to load with a FrameLoadError, marked handled (WP-106)", async () => {
    const asset = "0192f0c4-0001-7a51-9b3e-5c2a1f0e0099";
    registerSource(asset, {
      mediaType: "application/dicom",
      read: async () => Uint8Array.from([1, 2, 3]),
    });
    const failed = await imageLoader.loadImage(imageIdOf({ assetId: asset })).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(FrameLoadError);
    expect((failed as FrameLoadError).imageId).toBe(imageIdOf({ assetId: asset }));
    // The cache's unawaited copy of that rejection is marked handled; others are not.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const event = (reason: unknown) =>
      Object.assign(new Event("unhandledrejection", { cancelable: true }), {
        reason,
      }) as PromiseRejectionEvent;
    const frame = event(failed);
    quietFrameLoadErrors(frame);
    expect(frame.defaultPrevented).toBe(true);
    const other = event(new Error("something else"));
    quietFrameLoadErrors(other);
    expect(other.defaultPrevented).toBe(false);
    warn.mockRestore();
  });
});
