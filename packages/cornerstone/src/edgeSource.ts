/**
 * The edge cost of the image a view shows, for the magnetic polygon redraw (`livewire.ts`):
 * computed once per decoded image and window (grey images are seen through their window), in a
 * worker where the browser has them, and kept while the image is. A request returns the cost
 * once it is ready and starts it otherwise, so the first stroke on a large photo may begin
 * unsnapped and snap as soon as the cost arrives.
 */
import type { Types } from "@cornerstonejs/core";
import { type EdgeCost, edgeCost, type GreyWindow, lumaOf } from "./livewire.ts";

/** What the worker needs: the image's samples (a copy) and how a grey image is shown. */
export interface EdgeRequest {
  readonly data: ArrayLike<number> & { readonly buffer: ArrayBufferLike };
  readonly width: number;
  readonly height: number;
  readonly window?: GreyWindow;
}

export function edgeCostOfRequest({ data, width, height, window }: EdgeRequest): EdgeCost {
  return edgeCost(lumaOf(data, width, height, window), width, height);
}

interface Entry {
  readonly key: string;
  map?: EdgeCost;
  failed?: boolean;
}

const cache = new WeakMap<object, Entry>();

/** The grey window an image is shown through, or none for colour (its own RGB values). */
function windowOf(
  image: Types.IImage,
  voi: { readonly lower: number; readonly upper: number } | undefined,
): GreyWindow | undefined {
  if (image.color) return undefined;
  const scaled = image.preScale?.scaled === true;
  return {
    lower: voi?.lower ?? Number.NaN,
    upper: voi?.upper ?? Number.NaN,
    slope: scaled ? 1 : (image.slope ?? 1),
    intercept: scaled ? 0 : (image.intercept ?? 0),
  };
}

/**
 * The edge cost of `image` shown through `voi` (grey images), if computed; otherwise starts it and
 * calls `ready` once it is. Undefined until then, and for images it cannot be computed for.
 */
export function edgeCostFor(
  image: Types.IImage,
  voi: { readonly lower: number; readonly upper: number } | undefined,
  ready: () => void,
): EdgeCost | undefined {
  const window = windowOf(image, voi);
  const key = window ? `${window.lower}|${window.upper}` : "colour";
  const entry = cache.get(image);
  if (entry?.key === key) return entry.map;
  const fresh: Entry = { key };
  cache.set(image, fresh);
  const { columns: width, rows: height } = image;
  let pixels: Types.PixelDataTypedArray;
  try {
    pixels = image.getPixelData();
  } catch {
    fresh.failed = true;
    return undefined;
  }
  if (!pixels || width < 3 || height < 3) {
    fresh.failed = true;
    return undefined;
  }
  const source = pixels;
  const request = (): EdgeRequest => ({
    data: source.slice(),
    width,
    height,
    ...(window && { window }),
  });
  const done = (map: EdgeCost) => {
    if (cache.get(image) !== fresh) return;
    fresh.map = map;
    ready();
  };
  if (typeof Worker === "undefined") {
    // No workers (tests): here and now.
    fresh.map = edgeCostOfRequest(request());
    return fresh.map;
  }
  const worker = new Worker(new URL("./edges.worker.ts", import.meta.url), {
    type: "module",
    name: "ygg edge cost",
  });
  worker.onmessage = ({ data }: MessageEvent<EdgeCost>) => {
    worker.terminate();
    done(data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    worker.terminate();
    // Here instead (a worker refused by the page's policy, out of memory).
    try {
      done(edgeCostOfRequest(request()));
    } catch {
      fresh.failed = true;
    }
  };
  const message = request();
  worker.postMessage(message, [message.data.buffer as ArrayBuffer]);
  return undefined;
}
