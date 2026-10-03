/**
 * WP-12 spike: decrypted DICOM and NIfTI render through Cornerstone3D in headless Chrome
 * (WebGL2 on SwiftShader), and the plaintext never becomes a Blob, File or object URL.
 * The page is apps/web/spike/cs3d.html; findings are in docs/spikes/cs3d-loaders.md.
 */
import { createRequire } from "node:module";
import { expect, type Page, test } from "@playwright/test";
import {
  CHUNK_SIZE,
  encryptAsset,
  HEADER_BYTES,
  randomObjectKey,
  ready,
  TAG_BYTES,
  uuidv7,
} from "@yggdrasil/crypto";
import {
  ctSeries,
  ORIENTATION_PHANTOM,
  orientationPhantom,
  type PixelEncoding,
} from "@yggdrasil/scripts/synthetic";
import type { AssetInput } from "../spike/cs3d.ts";

type Point3 = [number, number, number];

/** VOI windows and the grey level (0–255) a value maps to under them. */
const CT_VOI = { lower: 0, upper: 200 };
const MR_VOI = { lower: 0, upper: 1000 };
const grey = (value: number, { lower, upper }: { lower: number; upper: number }) =>
  Math.round((255 * Math.min(Math.max(value - lower, 0), upper - lower)) / (upper - lower));

/**
 * The CT phantom: an elliptic body (40 HU), a lesion (120 HU) in every slice and a bright block
 * (700 HU) in the superior slices only, so a slice-order or in-plane flip moves something.
 * Pixel (x, y) of slice s lies at LPS (−126 + 4x, −126 + 4y, 5s − 40).
 */
const CT = {
  slices: 16,
  value(x: number, y: number, slice: number): number {
    if (((x - 32) / 27) ** 2 + ((y - 32) / 22) ** 2 > 1) return -1000;
    if (slice >= 12 && Math.abs(x - 24) < 4 && Math.abs(y - 40) < 4) return 700;
    if (Math.hypot(x - 38, y - 27) < 5) return 120;
    return 40;
  },
  world: (x: number, y: number, slice: number): Point3 => [
    -126 + 4 * x,
    -126 + 4 * y,
    5 * slice - 40,
  ],
};

interface CharLs {
  JpegLSEncoder: new () => {
    getDecodedBuffer(frame: object): Uint8Array;
    encode(): void;
    getEncodedBuffer(): Uint8Array;
    delete(): void;
  };
}

/** JPEG-LS lossless, encoded with the CharLS build the DICOM image loader decodes with. */
async function jpegLs(): Promise<PixelEncoding> {
  const require = createRequire(import.meta.url);
  const factory = require("@cornerstonejs/codec-charls/wasmjs") as () => Promise<CharLs>;
  const charls = await factory();
  return {
    transferSyntax: "1.2.840.10008.1.2.4.80",
    encode(pixels, columns, rows) {
      const encoder = new charls.JpegLSEncoder();
      const frame = { width: columns, height: rows, bitsPerSample: 12, componentCount: 1 };
      encoder.getDecodedBuffer(frame).set(pixels);
      encoder.encode();
      const bitstream = Uint8Array.from(encoder.getEncodedBuffer());
      encoder.delete();
      return bitstream;
    },
  };
}

/** Records every Blob, File and object URL made from binary data, and every CSP violation. */
function instrument(): void {
  const log: { kind: string; detail: string }[] = [];
  (window as unknown as { __leaks: typeof log }).__leaks = log;
  const binary = (parts: unknown) =>
    Array.isArray(parts) && parts.some((p) => p instanceof ArrayBuffer || ArrayBuffer.isView(p));
  const NativeBlob = window.Blob;
  window.Blob = class extends NativeBlob {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      if (binary(parts)) log.push({ kind: "Blob", detail: `${this.size} bytes` });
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
    log.push({ kind: "createObjectURL", detail: object.constructor.name });
    return createObjectURL(object);
  };
  document.addEventListener("securitypolicyviolation", (event) => {
    log.push({ kind: "csp", detail: `${event.violatedDirective} ${event.blockedURI}` });
  });
}

/** Encrypts assets as YGG1 containers and serves them with HTTP Range support only. */
async function serveEncrypted(page: Page) {
  await ready();
  const containers = new Map<string, Uint8Array>();
  const ranges: string[] = [];
  await page.route("**/spike-assets/*", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const container = containers.get(id);
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? "");
    if (!container || !range) return route.fulfill({ status: container ? 400 : 404 });
    ranges.push(range[0]);
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]) + 1, container.length);
    await route.fulfill({
      status: 206,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${start}-${end - 1}/${container.length}`,
      },
      body: Buffer.from(container.subarray(start, end)),
    });
  });
  return {
    ranges,
    async add(plaintext: Uint8Array): Promise<AssetInput> {
      const id = uuidv7();
      const key = randomObjectKey();
      const parts: Uint8Array[] = [];
      const params = { key, assetId: id, epoch: 1, keyMode: "derived" as const };
      const source = [plaintext];
      for await (const part of encryptAsset(
        { ...params, plaintextLength: plaintext.length },
        source,
      )) {
        parts.push(part);
      }
      containers.set(id, Buffer.concat(parts));
      return { id, url: `/spike-assets/${id}`, keyHex: Buffer.from(key).toString("hex") };
    },
  };
}

test("Cornerstone3D renders decrypted DICOM and NIfTI without Blobs or URLs", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(instrument);
  const server = await serveEncrypted(page);
  const series = ctSeries("SPIKE-001", { slices: CT.slices, value: CT.value });
  const dicom = await Promise.all(series.files.map((file) => server.add(file)));
  const encoding = await jpegLs();
  const compressed = ctSeries("SPIKE-002", { slices: CT.slices, value: CT.value, encoding });
  const dicomJls = await Promise.all(compressed.files.map((file) => server.add(file)));
  const lasFile = orientationPhantom("sform-las");
  const niftiLas = await server.add(lasFile);
  const niftiRps = await server.add(orientationPhantom("qform-rps"));

  await page.goto("/spike/cs3d.html");
  await page.evaluate(() => window.spike.ready);
  const renderer = await page.evaluate(() => window.spike.renderer());
  test.info().annotations.push({ type: "WebGL renderer", description: renderer });
  console.log(`WebGL renderer: ${renderer}`);
  const sampleWorld = (viewport: string, world: Point3) =>
    page.evaluate(([v, w]) => window.spike.sampleWorld(v, w), [viewport, world] as const);

  for (const [name, viewport, assets] of [
    ["explicit VR little endian", "dicom-stack", dicom],
    ["JPEG-LS (WASM codec)", "dicom-jls", dicomJls],
  ] as const) {
    await test.step(`DICOM stack through the ygg: loader, ${name}`, async () => {
      await page.evaluate(([v, a, voi]) => window.spike.showDicomStack(v, a, voi), [
        viewport,
        assets,
        CT_VOI,
      ] as const);
      // Slice 0 is inferior: no bright block.
      expect((await sampleWorld(viewport, CT.world(1, 1, 0))).value).toBe(0);
      expect((await sampleWorld(viewport, CT.world(38, 27, 0))).value).toBeCloseTo(
        grey(120, CT_VOI),
        -1,
      );
      expect((await sampleWorld(viewport, CT.world(24, 40, 0))).value).toBeCloseTo(
        grey(40, CT_VOI),
        -1,
      );
      await page.evaluate(([v]) => window.spike.setStackIndex(v, 14), [viewport] as const);
      const block = await sampleWorld(viewport, CT.world(24, 40, 14));
      expect(block.value).toBeCloseTo(grey(700, CT_VOI), -1);
      // Patient right (−x) on the screen's left, anterior (−y) at the top.
      const lesion = await sampleWorld(viewport, CT.world(38, 27, 14));
      expect(lesion.canvas[0]).toBeGreaterThan(block.canvas[0]);
      expect(lesion.canvas[1]).toBeLessThan(block.canvas[1]);
    });
  }

  await test.step("DICOM series as an MPR volume, instances shuffled", async () => {
    const shuffled = [...dicom].reverse();
    shuffled.push(...shuffled.splice(0, 5));
    const viewports = { axial: "dicom-axial", sagittal: "dicom-sagittal" };
    await page.evaluate(([v, a, voi]) => window.spike.showDicomVolume(v, a, voi), [
      viewports,
      shuffled,
      CT_VOI,
    ] as const);
    const jump = (viewport: string, world: Point3) =>
      page.evaluate(([v, w]) => window.spike.jumpToWorld(v, w), [viewport, world] as const);
    await jump("dicom-axial", CT.world(24, 40, 14));
    expect((await sampleWorld("dicom-axial", CT.world(24, 40, 14))).value).toBeCloseTo(
      grey(700, CT_VOI),
      -1,
    );
    expect((await sampleWorld("dicom-axial", CT.world(38, 27, 14))).value).toBeCloseTo(
      grey(120, CT_VOI),
      -1,
    );
    await jump("dicom-axial", CT.world(24, 40, 2));
    expect((await sampleWorld("dicom-axial", CT.world(24, 40, 2))).value).toBeCloseTo(
      grey(40, CT_VOI),
      -1,
    );
    // Sagittal through the block: present superiorly, absent inferiorly; superior is up.
    await jump("dicom-sagittal", CT.world(24, 40, 8));
    const superior = await sampleWorld("dicom-sagittal", CT.world(24, 40, 14));
    const inferior = await sampleWorld("dicom-sagittal", CT.world(24, 40, 3));
    expect(superior.value).toBeCloseTo(grey(700, CT_VOI), -1);
    expect(inferior.value).toBeCloseTo(grey(40, CT_VOI), -1);
    expect(superior.canvas[1]).toBeLessThan(inferior.canvas[1]);
  });

  await test.step("NIfTI parsed in a worker, orientation against the phantom", async () => {
    const lasViewports = {
      axial: "nifti-axial",
      coronal: "nifti-coronal",
      sagittal: "nifti-sagittal",
    };
    await page.evaluate(([v, a, voi]) => window.spike.showNifti(v, a, voi), [
      lasViewports,
      niftiLas,
      MR_VOI,
    ] as const);
    await page.evaluate(([v, a, voi]) => window.spike.showNifti(v, a, voi), [
      { axial: "nifti-b-axial" },
      niftiRps,
      MR_VOI,
    ] as const);
    // The RAS markers in LPS: right is −x, anterior −y, superior +z.
    const markers = {
      right: { world: [-35, 0, 0] as Point3, value: ORIENTATION_PHANTOM.right },
      anterior: { world: [0, -35, 0] as Point3, value: ORIENTATION_PHANTOM.anterior },
      superior: { world: [0, 0, 35] as Point3, value: ORIENTATION_PHANTOM.superior },
    };
    /** Checks the marker shows at its world position; returns where, as a fraction of the canvas. */
    const marker = async (viewport: string, name: keyof typeof markers) => {
      const { world, value } = markers[name];
      const found = await sampleWorld(viewport, world);
      expect(found.value, `${name} marker in ${viewport}`).toBeCloseTo(grey(value, MR_VOI), -1);
      return { x: found.canvas[0] / found.size[0], y: found.canvas[1] / found.size[1] };
    };
    for (const viewport of ["nifti-axial", "nifti-b-axial"]) {
      expect((await marker(viewport, "right")).x, "right on the screen's left").toBeLessThan(0.4);
      expect((await marker(viewport, "anterior")).y, "anterior at the top").toBeLessThan(0.4);
    }
    expect((await marker("nifti-coronal", "right")).x).toBeLessThan(0.4);
    expect((await marker("nifti-coronal", "superior")).y).toBeLessThan(0.4);
    expect((await marker("nifti-sagittal", "anterior")).x, "anterior on the left").toBeLessThan(
      0.4,
    );
    expect((await marker("nifti-sagittal", "superior")).y).toBeLessThan(0.4);
  });

  await test.step("a plaintext range costs only the chunks that hold it", async () => {
    const start = CHUNK_SIZE + 1000;
    const before = server.ranges.length;
    const bytes = await page.evaluate(([a, s, e]) => window.spike.readRange(a, s, e), [
      niftiLas,
      start,
      start + 100,
    ] as const);
    expect(bytes).toEqual([...lasFile.subarray(start, start + 100)]);
    // Chunk 1 is the last chunk: it holds the rest of the file.
    const chunk1 = HEADER_BYTES + CHUNK_SIZE + TAG_BYTES;
    const sealed1 = lasFile.length - CHUNK_SIZE + TAG_BYTES;
    expect(server.ranges.slice(before)).toEqual([
      `bytes=0-${HEADER_BYTES - 1}`,
      `bytes=${chunk1}-${chunk1 + sealed1 - 1}`,
    ]);
  });

  await test.step("no Blob, File, object URL, CSP violation or error", async () => {
    const leaks = await page.evaluate(() => (window as unknown as { __leaks: unknown[] }).__leaks);
    expect(leaks).toEqual([]);
    expect(errors).toEqual([]);
  });
});
