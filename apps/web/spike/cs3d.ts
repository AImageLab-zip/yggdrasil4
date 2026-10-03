/**
 * WP-12 spike page: renders decrypted DICOM and NIfTI through Cornerstone3D and exposes a small
 * API (`window.spike`) that the Playwright test drives (e2e/cs3d-spike.spec.ts). Dev-only: the
 * production build has a single input, index.html.
 */
import {
  cornerstoneStreamingImageVolumeLoader,
  Enums,
  getRenderingEngine,
  init,
  RenderingEngine,
  type Types,
  volumeLoader,
} from "@cornerstonejs/core";
import { init as initDicomImageLoader } from "@cornerstonejs/dicom-image-loader";
import { ready } from "@yggdrasil/crypto";
import type { NiftiReply } from "./nifti.worker.ts";
import {
  type EncryptedAsset,
  EncryptedReader,
  imageIdOf,
  prefetchInstance,
  registerYggImageLoader,
} from "./ygg-loader.ts";

export interface AssetInput {
  readonly id: string;
  readonly url: string;
  readonly keyHex: string;
}

export interface Sample {
  /** Canvas position in CSS pixels. */
  readonly canvas: [number, number];
  readonly size: [number, number];
  /** Grey level 0–255 (red channel) at that position. */
  readonly value: number;
}

type Orientation = "axial" | "coronal" | "sagittal";

const ENGINE = "spike";

const hexToBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));

const toAsset = ({ id, url, keyHex }: AssetInput): EncryptedAsset => ({
  id,
  url,
  key: hexToBytes(keyHex),
});

function engine(): RenderingEngine {
  const found = getRenderingEngine(ENGINE);
  if (!found) throw new Error("rendering engine missing");
  return found as RenderingEngine;
}

function viewportElement(viewportId: string): HTMLDivElement {
  const element = document.getElementById(viewportId);
  if (!(element instanceof HTMLDivElement)) throw new Error(`no element ${viewportId}`);
  return element;
}

function rendered(viewportId: string): Promise<void> {
  const element = viewportElement(viewportId);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${viewportId} did not render`)), 10_000);
    element.addEventListener(
      Enums.Events.IMAGE_RENDERED,
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function renderAndWait(viewportId: string): Promise<void> {
  const done = rendered(viewportId);
  engine().getViewport(viewportId).render();
  await done;
}

function enable(viewportId: string, orientation?: Orientation): void {
  engine().enableElement({
    viewportId,
    element: viewportElement(viewportId),
    type: orientation ? Enums.ViewportType.ORTHOGRAPHIC : Enums.ViewportType.STACK,
    defaultOptions: {
      background: [0, 0, 0],
      ...(orientation ? { orientation: orientation as Enums.OrientationAxis } : {}),
    },
  });
}

async function showDicomStack(
  viewportId: string,
  inputs: AssetInput[],
  voi: Types.VOIRange,
): Promise<void> {
  enable(viewportId);
  const assets = inputs.map(toAsset);
  for (const asset of assets) void prefetchInstance(asset);
  const viewport = engine().getViewport(viewportId) as Types.IStackViewport;
  const done = rendered(viewportId);
  await viewport.setStack(assets.map(imageIdOf), 0);
  viewport.setProperties({ voiRange: voi, interpolationType: Enums.InterpolationType.NEAREST });
  viewport.render();
  await done;
}

async function setStackIndex(viewportId: string, index: number): Promise<void> {
  const viewport = engine().getViewport(viewportId) as Types.IStackViewport;
  const done = rendered(viewportId);
  await viewport.setImageIdIndex(index);
  await done;
}

async function showVolume(
  volumeId: string,
  viewports: Partial<Record<Orientation, string>>,
  voi: Types.VOIRange,
): Promise<void> {
  for (const [orientation, viewportId] of Object.entries(viewports)) {
    enable(viewportId, orientation as Orientation);
    const viewport = engine().getViewport(viewportId) as Types.IVolumeViewport;
    await viewport.setVolumes([{ volumeId }]);
    viewport.setProperties({ voiRange: voi, interpolationType: Enums.InterpolationType.NEAREST });
    await renderAndWait(viewportId);
  }
}

/** A DICOM series as a streaming volume: every instance is decrypted first for its metadata. */
async function showDicomVolume(
  viewports: Partial<Record<Orientation, string>>,
  inputs: AssetInput[],
  voi: Types.VOIRange,
): Promise<void> {
  const assets = inputs.map(toAsset);
  await Promise.all(assets.map(prefetchInstance));
  const volumeId = `cornerstoneStreamingImageVolume:dicom-${assets[0]?.id}`;
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds: assets.map(imageIdOf),
  });
  await new Promise<void>((resolve) => {
    (volume as unknown as { load(callback: () => void): void }).load(() => resolve());
  });
  await showVolume(volumeId, viewports, voi);
}

/** A NIfTI file: decrypted here, parsed in a worker, rendered as a local volume. */
async function showNifti(
  viewports: Partial<Record<Orientation, string>>,
  input: AssetInput,
  voi: Types.VOIRange,
): Promise<{ dimensions: number[]; spacing: number[]; origin: number[]; direction: number[] }> {
  const asset = toAsset(input);
  const plaintext = await (await EncryptedReader.open(asset)).readAll();
  const worker = new Worker(new URL("./nifti.worker.ts", import.meta.url), { type: "module" });
  const reply = await new Promise<NiftiReply>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<NiftiReply>) => resolve(event.data);
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage(plaintext.buffer, [plaintext.buffer]);
  });
  worker.terminate();
  if (!reply.ok) throw new Error(reply.error);
  const { dimensions, spacing, origin, direction, scalars } = reply.volume;
  const bits = scalars.BYTES_PER_ELEMENT * 8;
  // No colon: createLocalVolume names its slices `${volumeId}_slice_${i}`, and Cornerstone takes
  // a colon in an image ID for a loader scheme (its default VOI would try to load a slice).
  const volumeId = `nifti-${asset.id}`;
  const volume = volumeLoader.createLocalVolume(volumeId, {
    dimensions,
    spacing,
    origin,
    direction: direction as Types.Mat3,
    scalarData: scalars,
    metadata: {
      BitsAllocated: bits,
      BitsStored: bits,
      HighBit: bits - 1,
      SamplesPerPixel: 1,
      PhotometricInterpretation: "MONOCHROME2",
      PixelRepresentation: scalars instanceof Uint8Array || scalars instanceof Uint16Array ? 0 : 1,
      Modality: "MR",
      ImageOrientationPatient: direction.slice(0, 6),
      PixelSpacing: [spacing[1], spacing[0]],
      FrameOfReferenceUID: `2.25.${BigInt(`0x${asset.id.replaceAll("-", "")}`)}`,
      Columns: dimensions[0],
      Rows: dimensions[1],
      voiLut: [],
      VOILUTFunction: "LINEAR",
    },
  });
  // A local volume's texture is only uploaded for frames marked as updated.
  (volume as unknown as { invalidate(): void }).invalidate();
  await showVolume(volumeId, viewports, voi);
  return { dimensions, spacing, origin, direction };
}

/** Plaintext bytes `[start, end)` of an asset, as numbers (for the test to compare). */
async function readRange(input: AssetInput, start: number, end: number): Promise<number[]> {
  const reader = await EncryptedReader.open(toAsset(input));
  return [...(await reader.read(start, end))];
}

/** Moves a volume viewport's slice to the plane through `world` (LPS, mm). */
async function jumpToWorld(viewportId: string, world: Types.Point3): Promise<void> {
  const viewport = engine().getViewport(viewportId) as Types.IVolumeViewport;
  const { focalPoint, position, viewPlaneNormal } = viewport.getCamera();
  if (!focalPoint || !position || !viewPlaneNormal) throw new Error("camera incomplete");
  const along = [0, 1, 2].reduce(
    (sum, i) => sum + ((world[i] ?? 0) - (focalPoint[i] ?? 0)) * (viewPlaneNormal[i] ?? 0),
    0,
  );
  const shift = (point: Types.Point3) =>
    point.map((v, i) => v + along * (viewPlaneNormal[i] ?? 0)) as Types.Point3;
  viewport.setCamera({ focalPoint: shift(focalPoint), position: shift(position) });
  await renderAndWait(viewportId);
}

function readPixel(viewportId: string, canvas: [number, number]): Sample {
  const viewport = engine().getViewport(viewportId);
  const element = viewport.canvas;
  const scale = element.width / element.clientWidth;
  const context = element.getContext("2d");
  if (!context) throw new Error("viewport canvas has no 2D context");
  const x = Math.floor(canvas[0] * scale);
  const y = Math.floor(canvas[1] * scale);
  const [value = 0] = context.getImageData(x, y, 1, 1).data;
  return { canvas, size: [element.clientWidth, element.clientHeight], value };
}

/** The grey level displayed at a world point (LPS, mm) of the current slice. */
function sampleWorld(viewportId: string, world: Types.Point3): Sample {
  const viewport = engine().getViewport(viewportId);
  return readPixel(viewportId, viewport.worldToCanvas(world) as [number, number]);
}

/** The WebGL renderer behind the viewports (SwiftShader in headless CI). */
function renderer(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "no WebGL2";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

async function start(): Promise<void> {
  await ready();
  init();
  initDicomImageLoader({ maxWebWorkers: 1 });
  volumeLoader.registerVolumeLoader(
    "cornerstoneStreamingImageVolume",
    cornerstoneStreamingImageVolumeLoader as unknown as Types.VolumeLoaderFn,
  );
  registerYggImageLoader();
  new RenderingEngine(ENGINE);
}

export const spike = {
  ready: start(),
  showDicomStack,
  setStackIndex,
  showDicomVolume,
  showNifti,
  jumpToWorld,
  sampleWorld,
  readPixel,
  readRange,
  renderer,
};

declare global {
  interface Window {
    spike: typeof spike;
  }
}

window.spike = spike;
