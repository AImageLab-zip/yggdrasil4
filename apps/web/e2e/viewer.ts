/**
 * Viewer checks: pixel sampling through the stack viewer's test hooks
 * (`packages/cornerstone/src/testHooks.ts`), an instrumentation that records any plaintext put
 * into a Blob, File or object URL, and the strict Content Security Policy the viewer must work
 * under, injected into the dev server's page.
 */
import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { WEB_URL } from "./env.ts";

/** Chrome flags for specs that use `strictCsp` (see there). */
export const LOCAL_SERVICES_ARGS = [
  "--enable-unsafe-swiftshader",
  "--disable-features=LocalNetworkAccessChecks",
];

type Point = [number, number];
type Rgb = [number, number, number];

interface Sample {
  readonly canvas: Point;
  readonly size: Point;
  readonly rgb: Rgb;
}

/** Init script: the stack viewers register their hooks in this object. */
export function enableViewerHooks(): void {
  (globalThis as { __yggViewers?: object }).__yggViewers = {};
}

/** Calls `method` of the hooks the viewer of series `id` registered. */
const hookCaller =
  (page: Page, id: string) =>
  <T>(method: string, ...args: unknown[]) =>
    page.evaluate(
      async ([id, method, args]) => {
        const hooks = (globalThis as { __yggViewers?: Record<string, Record<string, unknown>> })
          .__yggViewers;
        const hook = hooks?.[id];
        if (!hook) throw new Error(`no viewer hook for ${id}`);
        const fn = hook[method] as (...a: unknown[]) => unknown;
        return (await fn(...args)) as T;
      },
      [id, method, args] as const,
    ) as Promise<T>;

/** The hooks of the stack viewer showing series `id`. */
export function viewerHook(page: Page, id: string) {
  const call = hookCaller(page, id);
  return {
    render: () => call<void>("render"),
    /** How many images the stack has. */
    count: () =>
      page.evaluate(
        (id) =>
          (globalThis as { __yggViewers?: Record<string, { count: number }> }).__yggViewers?.[id]
            ?.count ?? 0,
        id,
      ),
    /** The index of the image on screen. */
    index: () => call<number>("index"),
    interpolation: () => call<string>("interpolation"),
    setIndex: (index: number) => call<void>("setIndex", index),
    /** What is displayed at the centre of pixel `[column, row]` of the current image's file. */
    sampleImage: async (pixel: readonly [number, number]) => {
      await call<void>("render");
      return call<Sample>("sampleImage", pixel);
    },
    /** The decoded samples of pixel `[column, row]` of the current image (grey, or RGB). */
    imageValues: (pixel: readonly [number, number]) => call<number[]>("imageValues", pixel),
    /** Where pixel `[column, row]` of the current image is in the page, for mouse events. */
    clientPointOfImage: (pixel: Point) => call<Point>("clientPointOfImage", pixel),
    /** Red, green, blue and alpha of the 2D mask layer at pixel `[column, row]`, once drawn. */
    labelmapImage: async (pixel: Point) => {
      await call<void>("render");
      // The layer draws on the next animation frame.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      return call<[number, number, number, number]>("labelmapImage", pixel);
    },
    /** The camera's focal point and parallel scale, and the window. */
    view: () =>
      call<{
        focalPoint: [number, number, number];
        parallelScale: number;
        voi: { lower: number; upper: number } | undefined;
      }>("view"),
    /** Sets the window to `lower`–`upper` (modality values) and waits until it is drawn. */
    setVoi: (lower: number, upper: number) => call<void>("setVoi", lower, upper),
  };
}

/** A shape the overlay of a view draws (`ShapeOverlay.tsx`), as its test attributes give it. */
export interface DrawnShape {
  readonly key: string;
  readonly task: string;
  readonly geometry: string;
  readonly label: string;
  /** Its handles in the view's canvas (CSS pixels): the point, a box's corners, a polygon's vertices. */
  readonly points: Point[];
  /** The selector, plaintext (only while the viewer hooks are enabled). */
  readonly selector: {
    space: string;
    frame?: number;
    geometry: { type: string; coordinates?: unknown; min?: number[]; max?: number[] };
  };
}

/** The shapes drawn over `view` (`axial`, `stack`, …), with the canvas' place in the page. */
export async function drawnShapes(page: Page, view: string) {
  return page.evaluate((view) => {
    const svg = document.querySelector(`[data-guide="shape-overlay"][data-view="${view}"]`);
    const box = svg?.getBoundingClientRect();
    const shapes = [...(svg?.querySelectorAll('[data-guide="shape"]') ?? [])].map((g) => ({
      key: g.getAttribute("data-key") ?? "",
      task: g.getAttribute("data-task") ?? "",
      geometry: g.getAttribute("data-geometry") ?? "",
      label: g.getAttribute("data-label") ?? "",
      points: (g.getAttribute("data-points") ?? "")
        .split(" ")
        .filter(Boolean)
        .map((pair) => pair.split(",").map(Number) as [number, number]),
      selector: JSON.parse(g.getAttribute("data-selector") ?? "null"),
    }));
    return { origin: [box?.left ?? 0, box?.top ?? 0] as [number, number], shapes };
  }, view) as Promise<{ origin: Point; shapes: DrawnShape[] }>;
}

/** The shapes in progress drawn over `view`: their task and their points in the canvas. */
export async function drawnSketches(page: Page, view: string) {
  return page.evaluate((view) => {
    const svg = document.querySelector(`[data-guide="shape-overlay"][data-view="${view}"]`);
    return [...(svg?.querySelectorAll('[data-guide="shape-sketch"]') ?? [])].map((g) => ({
      task: g.getAttribute("data-task") ?? "",
      points: (g.getAttribute("data-points") ?? "").split(" ").filter(Boolean),
    }));
  }, view);
}

type Point3 = [number, number, number];

/** The hooks of the volume viewer showing series `id`, by viewport (`axial`, …, or `plane`). */
export function volumeHook(page: Page, id: string) {
  const call = hookCaller(page, id);
  return {
    render: () => call<void>("render"),
    /** What is displayed at a world position (LPS mm) projected on `plane`, after a render. */
    sampleWorld: async (plane: string, world: Point3) => {
      await call<void>("render");
      return call<Sample>("sampleWorld", plane, world);
    },
    /** Where a world position projects in the page, for mouse events. */
    clientPoint: (plane: string, world: Point3) => call<Point>("clientPoint", plane, world),
    focalPoint: (plane: string) => call<Point3>("focalPoint", plane),
    viewPlaneNormal: (plane: string) => call<Point3>("viewPlaneNormal", plane),
    voi: (plane: string) => call<{ lower: number; upper: number }>("voi", plane),
    /** The labelmap layer's red, green, blue and alpha at a world position on `plane`. */
    labelmapSample: (plane: string, world: Point3) =>
      call<[number, number, number, number]>("labelmapSample", plane, world),
    /** How many label surfaces the volume rendering draws. */
    surfaces: () => call<number>("surfaces"),
  };
}

/**
 * Init script: records every Blob or File made from binary data, every object URL of anything
 * but a text-only Blob (Cornerstone's SVG cursors are built from strings), every image given a
 * `data:` URL, and every CSP violation, in `window.__leaks`.
 */
export function instrumentPlaintext(): void {
  const log: { kind: string; detail: string }[] = [];
  (window as unknown as { __leaks: typeof log }).__leaks = log;
  const textOnly = new WeakSet<Blob>();
  const binary = (parts: unknown) =>
    Array.isArray(parts) && parts.some((p) => p instanceof ArrayBuffer || ArrayBuffer.isView(p));
  const NativeBlob = window.Blob;
  window.Blob = class extends NativeBlob {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      if (binary(parts)) log.push({ kind: "Blob", detail: `${this.size} bytes` });
      else if ((parts ?? []).every((p) => typeof p === "string")) textOnly.add(this);
    }
  };
  const NativeFile = window.File;
  window.File = class extends NativeFile {
    constructor(parts: BlobPart[], name: string, options?: FilePropertyBag) {
      super(parts, name, options);
      if (binary(parts)) log.push({ kind: "File", detail: `${this.size} bytes` });
    }
  };
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object: Blob | MediaSource) => {
    if (!(object instanceof NativeBlob && textOnly.has(object))) {
      log.push({ kind: "createObjectURL", detail: object.constructor.name });
    }
    return createObjectURL(object);
  };
  // An image drawn from a `data:` URL (the DICOM image loader's JPEG path did that).
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    ...src,
    set(this: HTMLImageElement, value: string) {
      if (String(value).startsWith("data:")) log.push({ kind: "data: URL", detail: "img" });
      src?.set?.call(this, value);
    },
  });
  document.addEventListener("securitypolicyviolation", (event) => {
    log.push({ kind: "csp", detail: `${event.violatedDirective} ${event.blockedURI}` });
  });
}

/** What `instrumentPlaintext` recorded. */
export function leaks(page: Page) {
  return page.evaluate(() => (window as unknown as { __leaks: unknown[] }).__leaks);
}

/**
 * Serves the app's HTML under the policy a production viewer page must work with
 * (docs/spikes/cs3d-loaders.md): no `blob:`, no `'unsafe-eval'`, workers from the page's origin.
 * The dev server's own inline scripts (React refresh) are allowed by hash; `connect-src` allows
 * the dev server's websocket and the storage endpoint the presigned URLs point at.
 *
 * A document fulfilled here has no network address, so Chrome's Local Network Access checks
 * would block its requests to the local dev services: specs using this run Chrome with
 * `LOCAL_SERVICES_ARGS`.
 */
export async function strictCsp(page: Page, storageOrigin: string): Promise<void> {
  await page.route(
    (url) => url.origin === new URL(WEB_URL).origin && !url.pathname.startsWith("/v1/"),
    async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const response = await route.fetch();
      const html = await response.text();
      const hashes = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
        .map(([, body]) => body ?? "")
        .filter((body) => body.trim() !== "")
        .map((body) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`);
      const policy = [
        "default-src 'self'",
        `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(" ")}`,
        "worker-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self'",
        "font-src 'self'",
        `connect-src 'self' ws: ${storageOrigin}`,
      ].join("; ");
      await route.fulfill({
        response,
        body: html,
        headers: { ...response.headers(), "content-security-policy": policy },
      });
    },
  );
}
