/**
 * Cornerstone3D for this page, started once (docs/spikes/cs3d-loaders.md): core, the DICOM image
 * loader with its decode worker, the tools, the `ygg:` image loader, the streaming volume loader
 * and one rendering engine that every viewport shares. This module and everything that imports Cornerstone load lazily, with
 * the viewer chunk.
 *
 * Cache policy: decoded images are kept in Cornerstone's cache up to `CACHE_BYTES`; a viewer
 * releases its series' images and Part 10 instances when it closes (`releaseAsset`), and
 * `purge()` drops everything when the keys lock.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  getRenderingEngine,
  init as initCore,
  RenderingEngine,
  Settings,
  type Types,
  volumeLoader,
} from "@cornerstonejs/core";
import { init as initDicomLoader } from "@cornerstonejs/dicom-image-loader";
import {
  addTool,
  CrosshairsTool,
  init as initTools,
  MagnifyTool,
  PanTool,
  StackScrollTool,
  TrackballRotateTool,
  WindowLevelTool,
  ZoomTool,
} from "@cornerstonejs/tools";
import { registerYggLoader, releaseAll } from "./loader.ts";
import { forgetVolumeFiles } from "./volumes.ts";

const ENGINE_ID = "ygg";
/** Decoded images kept in memory across the open viewers. */
export const CACHE_BYTES = 512 * 1024 * 1024;

let started: Promise<void> | undefined;

/** Starts Cornerstone once per page; later calls return the same promise. */
export function startCornerstone(): Promise<void> {
  started ??= (async () => {
    initCore();
    initDicomLoader({
      maxWebWorkers: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)),
    });
    initTools();
    // The tools draw their cursors as SVG object URLs, which a CSP without `blob:` refuses; the
    // viewer shows a crosshair cursor itself (spec §12).
    Settings.getRuntimeSettings().set("useCursors", false);
    for (const tool of [
      WindowLevelTool,
      PanTool,
      ZoomTool,
      StackScrollTool,
      MagnifyTool,
      CrosshairsTool,
      TrackballRotateTool,
    ]) {
      addTool(tool);
    }
    registerYggLoader();
    volumeLoader.registerVolumeLoader(
      "cornerstoneStreamingImageVolume",
      cornerstoneStreamingImageVolumeLoader as unknown as Types.VolumeLoaderFn,
    );
    cache.setMaxCacheSize(CACHE_BYTES);
    new RenderingEngine(ENGINE_ID);
  })();
  return started;
}

export function renderingEngine(): RenderingEngine {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) throw new Error("Cornerstone is not started");
  return engine as RenderingEngine;
}

/** Drops every decoded image and Part 10 instance (the keys locked). */
export function purge(): void {
  if (!started) return;
  releaseAll();
  forgetVolumeFiles();
  cache.purgeCache();
}
