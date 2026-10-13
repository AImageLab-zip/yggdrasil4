/**
 * The light entry of `@yggdrasil/cornerstone`: plugins register `StackViewer` and `VolumeViewer`
 * at load time, and Cornerstone (several megabytes, docs/spikes/cs3d-loaders.md) loads only when
 * a viewer mounts.
 */
import type { ViewerProps } from "@yggdrasil/plugin-api";
import { lazy, Suspense } from "react";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  loading: { id: "stackViewer.loadingViewer", defaultMessage: "Loading the viewer…" },
});

/** Set once the viewer chunk starts loading, so `purgeViewers` knows there is something to drop. */
let engine: Promise<typeof import("./engine.ts")> | undefined;

const LazyStackViewer = lazy(() => {
  engine ??= import("./engine.ts");
  return import("./StackViewer.tsx");
});

const LazyVolumeViewer = lazy(() => {
  engine ??= import("./engine.ts");
  return import("./VolumeViewer.tsx");
});

function Loading() {
  const intl = useIntl();
  return (
    <p role="status" className="p-6 text-center text-sm text-fg-muted">
      {intl.formatMessage(messages.loading)}
    </p>
  );
}

/** The stack viewer for DICOM series and PNG or JPEG pictures (WP-23). */
export function StackViewer(props: ViewerProps) {
  return (
    <Suspense fallback={<Loading />}>
      <LazyStackViewer {...props} />
    </Suspense>
  );
}

/**
 * The volume viewer for DICOM, NIfTI and NRRD volumes (WP-24): layout `mpr` (three planes with
 * crosshairs) or `plane` (one plane, for hanging protocol cells).
 */
export function VolumeViewer(props: ViewerProps) {
  return (
    <Suspense fallback={<Loading />}>
      <LazyVolumeViewer {...props} />
    </Suspense>
  );
}

/** Drops every decoded image and decrypted instance Cornerstone holds (call when keys lock). */
export function purgeViewers(): void {
  void engine?.then(({ purge }) => purge());
}

const LazySlideViewer = lazy(() => {
  engine ??= import("./engine.ts");
  return import("./SlideViewer.tsx");
});

/** The slide viewer for whole-slide images (WP-88): tiles read by range, shapes in level-0 pixels. */
export function SlideViewer(props: ViewerProps) {
  return (
    <Suspense fallback={<Loading />}>
      <LazySlideViewer {...props} />
    </Suspense>
  );
}

const LazyMeshViewer = lazy(() => import("./MeshViewer.tsx"));

/** The mesh viewer for surface meshes (WP-90): STL, PLY and OBJ drawn in 3D with VTK.js. */
export function MeshViewer(props: ViewerProps) {
  return (
    <Suspense fallback={<Loading />}>
      <LazyMeshViewer {...props} />
    </Suspense>
  );
}

const LazySignalViewer = lazy(() => import("./SignalViewer.tsx"));

/** The waveform viewer for ECG and EEG recordings (WP-91): channels on a canvas, read by range. */
export function SignalViewer(props: ViewerProps) {
  return (
    <Suspense fallback={<Loading />}>
      <LazySignalViewer {...props} />
    </Suspense>
  );
}
