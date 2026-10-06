// @vitest-environment jsdom
/**
 * JPEG Baseline colour DICOM decodes in the codec worker, never through a Blob or a `data:` URL
 * (WP-38, review finding M8; architecture §4.7). The DICOM image loader's own branch for these
 * frames draws them with an `<img>` from a `data:` URL made of a Blob; the patch in
 * `patches/@cornerstonejs__dicom-image-loader*.patch` sends them to the worker like every other
 * transfer syntax.
 */
import { getWebWorkerManager, imageLoader, init as initCore } from "@cornerstonejs/core";
import { init as initDicomLoader } from "@cornerstonejs/dicom-image-loader";
import { COLOUR_JPEG, colourJpegDicom } from "@yggdrasil/scripts/synthetic";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseImageId, registerSource, registerYggLoader, releaseAll } from "../src/loader.ts";

const ASSET = "0192f0c4-0001-7a51-9b3e-5c2a1f0e0001";

interface Task {
  transferSyntax: string;
  imageFrame: Record<string, unknown>;
}

describe("JPEG Baseline colour frames", () => {
  const blobs: string[] = [];
  const sources: string[] = [];
  const RealBlob = globalThis.Blob;
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");

  beforeEach(() => {
    blobs.length = 0;
    sources.length = 0;
    globalThis.Blob = class extends RealBlob {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options);
        blobs.push(options?.type ?? "");
      }
    };
    // jsdom's `Image` ignores subclasses: instrument the element's `src` itself.
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...src,
      set(value: string) {
        sources.push(value.slice(0, 32));
      },
    });
  });

  afterEach(() => {
    globalThis.Blob = RealBlob;
    if (src) Object.defineProperty(HTMLImageElement.prototype, "src", src);
    vi.restoreAllMocks();
    releaseAll();
  });

  it("go to the decode worker: no Blob, no data: URL", async () => {
    const tasks: Task[] = [];
    const workers = getWebWorkerManager();
    // jsdom has no Worker: the decode worker is never started, its task is answered here.
    vi.spyOn(workers, "registerWorker").mockImplementation(() => undefined);
    vi.spyOn(workers, "executeTask").mockImplementation(
      async (_worker: string, _name: string, args: unknown) => {
        const task = args as Task;
        tasks.push(task);
        // What libjpeg-turbo returns: the frame as interleaved RGB.
        const { width, height } = COLOUR_JPEG;
        const pixelData = new Uint8Array(width * height * 3).fill(128);
        return { ...task.imageFrame, pixelData, pixelDataLength: pixelData.length };
      },
    );
    initCore();
    initDicomLoader({ maxWebWorkers: 1 });
    registerYggLoader();
    const dicom = colourJpegDicom("Doe^Jane");
    registerSource(ASSET, {
      mediaType: "application/dicom",
      read: async () => Uint8Array.from(dicom),
    });

    const loading = imageLoader.loadImage(baseImageId(ASSET)).catch((error: unknown) => error);
    // Before the fix the load never settles in jsdom (the <img> never loads): give it time.
    await Promise.race([loading, new Promise((resolve) => setTimeout(resolve, 1000))]);

    expect(blobs).toEqual([]);
    expect(sources).toEqual([]);
    expect(tasks.map((task) => task.transferSyntax)).toEqual(["1.2.840.10008.1.2.4.50"]);
    expect(tasks[0]?.imageFrame).toMatchObject({ samplesPerPixel: 3, bitsAllocated: 8 });
  });
});
