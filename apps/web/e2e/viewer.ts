/**
 * Viewer checks (WP-23): pixel sampling through the stack viewer's test hooks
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
    interpolation: () => call<string>("interpolation"),
    setIndex: (index: number) => call<void>("setIndex", index),
    /** What is displayed at the centre of pixel `[column, row]` of the current image's file. */
    sampleImage: async (pixel: Point) => {
      await call<void>("render");
      return call<Sample>("sampleImage", pixel);
    },
  };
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
  };
}

/**
 * Init script: records every Blob or File made from binary data, every object URL of anything
 * but a text-only Blob (Cornerstone's SVG cursors are built from strings), and every CSP
 * violation, in `window.__leaks`.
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
        "img-src 'self' data:",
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
