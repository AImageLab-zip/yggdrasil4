/**
 * The volume rendering's look (spec §12; `rendering3d.ts`): the scan in grey through vtk transfer
 * functions, and the workspace's shown labelmaps of the series as surfaces in their labels'
 * colours, built in `surface.worker.ts`. Our own vtk actors beside Cornerstone's volume, not its
 * segmentation module, for the reason `LabelmapOverlay.tsx` gives: the masks are the host's.
 */
import type { Types } from "@cornerstonejs/core";
import "@kitware/vtk.js/Rendering/OpenGL/Profiles/Geometry";
import vtkCellArray from "@kitware/vtk.js/Common/Core/CellArray";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkPiecewiseFunction from "@kitware/vtk.js/Common/DataModel/PiecewiseFunction";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import type { VolumeGeometry } from "@yggdrasil/specs";
import type { Labelmap, LabelmapLayer, ShownLabelmap } from "@yggdrasil/viewer-shell";
import { useEffect, useMemo, useRef } from "react";
import {
  greyRamp,
  rgbOf,
  SCAN_UNIT_DISTANCE,
  SURFACE_LIGHT,
  surfaceOpacity,
  type ValueWindow,
} from "./rendering3d.ts";
import type { LabelSurface } from "./surfaces.ts";

/** What `surface.worker.ts` is asked: a copy of a mask's voxels (transferred) and its labels. */
export interface SurfaceRequest {
  readonly id: number;
  readonly voxels: ArrayBuffer;
  /** 16-bit voxels; else 8-bit. */
  readonly wide: boolean;
  readonly geometry: VolumeGeometry;
  readonly values: readonly number[];
}

export interface SurfaceReply {
  readonly id: number;
  readonly surfaces: LabelSurface[];
  readonly error?: string;
}

/** How long after a mask's last change its surfaces are built again (a stroke, a proposal). */
export const REBUILD_MS = 600;

/** Shows the scan of rendering `rendering` in grey for window `window`. */
export function showGrey(rendering: Types.IVolumeViewport, window: ValueWindow): void {
  const actor = rendering.getDefaultActor()?.actor as
    | { getProperty?: () => unknown; isA?: (name: string) => boolean }
    | undefined;
  if (!actor?.isA?.("vtkVolume")) return;
  const property = actor.getProperty?.() as {
    setRGBTransferFunction(index: number, fn: unknown): void;
    setScalarOpacity(index: number, fn: unknown): void;
    setUseGradientOpacity(index: number, use: boolean): void;
    setScalarOpacityUnitDistance(index: number, distance: number): void;
    setShade(shade: boolean): void;
    setAmbient(value: number): void;
    setDiffuse(value: number): void;
    setSpecular(value: number): void;
  };
  const ramp = greyRamp(window);
  const grey = vtkColorTransferFunction.newInstance();
  for (const [value, level] of ramp.grey) grey.addRGBPoint(value, level, level, level);
  const [low] = ramp.grey[0] ?? [0];
  const [high] = ramp.grey[ramp.grey.length - 1] ?? [1];
  grey.setMappingRange(low, high);
  const opacity = vtkPiecewiseFunction.newInstance();
  for (const [value, alpha] of ramp.opacity) opacity.addPoint(value, alpha);
  property.setRGBTransferFunction(0, grey);
  property.setScalarOpacity(0, opacity);
  property.setUseGradientOpacity(0, false);
  // The ramp's opacity per this many millimetres, not vtk's 1: per millimetre, a few millimetres
  // of bone or enamel were opaque and hid the masks drawn on them (the owner's review of 10
  // November 2026); per 25 mm the scan is glass around the masks' colours.
  property.setScalarOpacityUnitDistance(0, SCAN_UNIT_DISTANCE);
  // Shading gives depth; white light keeps the grey grey.
  property.setShade(true);
  property.setAmbient(0.3);
  property.setDiffuse(0.7);
  property.setSpecular(0.1);
}

interface Built {
  readonly labelmap: Labelmap;
  version: number;
  /** The actors by label value. */
  readonly actors: Map<number, ReturnType<typeof vtkActor.newInstance>>;
}

/** The surfaces of the masks shown over one series, as actors of one rendering. */
export class RenderingSurfaces {
  private worker: Worker | null = null;
  private readonly built = new Map<number, Built>();
  private shown: readonly ShownLabelmap[] = [];
  private opacity = 0;
  private inFlight: { id: number; labelmap: Labelmap; version: number } | null = null;
  private requests = 0;
  private closed = false;

  constructor(private readonly rendering: Types.IVolumeViewport) {}

  /** The masks to show and the layer's opacity: drops what went, restyles, builds what changed. */
  update(shown: readonly ShownLabelmap[], opacity: number): void {
    if (this.closed) return;
    this.shown = shown;
    this.opacity = opacity;
    const ids = new Set(shown.flatMap(({ labelmap }) => (labelmap ? [labelmap.id] : [])));
    for (const [id, built] of this.built) {
      if (!ids.has(id)) {
        this.remove(built);
        this.built.delete(id);
      }
    }
    this.style();
    this.next();
  }

  /** Every actor's colour and opacity from the shown masks; hidden labels are not drawn. */
  private style(): void {
    for (const mask of this.shown) {
      const built = mask.labelmap && this.built.get(mask.labelmap.id);
      if (!built) continue;
      for (const [value, actor] of built.actors) {
        const segment = mask.segments.find((each) => each.value === value);
        const alpha = segment ? surfaceOpacity(this.opacity, segment.opacity, mask.own) : 0;
        const property = actor.getProperty();
        const [r, g, b] = rgbOf(segment?.color ?? "");
        property.setColor(r, g, b);
        property.setOpacity(alpha);
        actor.setVisibility(alpha > 0);
      }
    }
    this.rendering.render();
  }

  /** Starts building the first mask whose surfaces are missing or out of date. */
  private next(): void {
    if (this.inFlight || this.closed) return;
    const stale = this.shown.find(
      ({ labelmap }) => labelmap && this.built.get(labelmap.id)?.version !== labelmap.version,
    );
    const labelmap = stale?.labelmap;
    if (!stale || !labelmap) return;
    const id = ++this.requests;
    this.inFlight = { id, labelmap, version: labelmap.version };
    const voxels = labelmap.voxels.slice();
    const request: SurfaceRequest = {
      id,
      voxels: voxels.buffer,
      wide: voxels instanceof Uint16Array,
      geometry: labelmap.geometry,
      values: stale.segments.map(({ value }) => value),
    };
    this.worker ??= this.start();
    this.worker.postMessage(request, [voxels.buffer]);
  }

  private start(): Worker {
    const worker = new Worker(new URL("./surface.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<SurfaceReply>) => this.done(data);
    worker.onerror = () => {
      // A worker that failed builds nothing more; the scan and the planes still show.
      this.inFlight = null;
      this.worker?.terminate();
      this.worker = null;
    };
    return worker;
  }

  private done(reply: SurfaceReply): void {
    const flight = this.inFlight;
    if (this.closed || !flight || flight.id !== reply.id) return;
    this.inFlight = null;
    if (reply.error) console.warn(`label surfaces: ${reply.error}`);
    const { labelmap, version } = flight;
    if (this.shown.some((mask) => mask.labelmap === labelmap)) {
      const previous = this.built.get(labelmap.id);
      if (previous) this.remove(previous);
      const built: Built = { labelmap, version, actors: new Map() };
      for (const surface of reply.surfaces) {
        const actor = surfaceActor(surface);
        built.actors.set(surface.value, actor);
        this.rendering.addActor({ uid: actorUid(labelmap, surface.value), actor: actor as never });
      }
      this.built.set(labelmap.id, built);
      this.style();
    }
    this.next();
  }

  private remove(built: Built): void {
    const uids = [...built.actors.keys()].map((value) => actorUid(built.labelmap, value));
    if (uids.length > 0) this.rendering.removeActors(uids);
    for (const actor of built.actors.values()) {
      actor.getMapper()?.getInputData()?.delete();
      actor.getMapper()?.delete();
      actor.delete();
    }
    built.actors.clear();
  }

  /** How many label surfaces are drawn (end-to-end tests). */
  get drawn(): number {
    let count = 0;
    for (const built of this.built.values()) {
      for (const actor of built.actors.values()) if (actor.getVisibility()) count++;
    }
    return count;
  }

  dispose(): void {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const built of this.built.values()) this.remove(built);
    this.built.clear();
  }
}

function actorUid(labelmap: Labelmap, value: number): string {
  return `ygg-surface-${labelmap.id}-${value}`;
}

function surfaceActor({ points, normals, triangles }: LabelSurface) {
  const polyData = vtkPolyData.newInstance();
  polyData.getPoints().setData(points, 3);
  const cells = new Uint32Array((triangles.length / 3) * 4);
  for (let t = 0, c = 0; t < triangles.length; t += 3) {
    cells[c++] = 3;
    cells[c++] = triangles[t] ?? 0;
    cells[c++] = triangles[t + 1] ?? 0;
    cells[c++] = triangles[t + 2] ?? 0;
  }
  polyData.setPolys(vtkCellArray.newInstance({ values: cells }));
  polyData
    .getPointData()
    .setNormals(
      vtkDataArray.newInstance({ name: "Normals", numberOfComponents: 3, values: normals }),
    );
  const mapper = vtkMapper.newInstance();
  mapper.setInputData(polyData);
  mapper.setScalarVisibility(false);
  const actor = vtkActor.newInstance();
  actor.setMapper(mapper);
  // Bright on every side (the owner's review of 10 November 2026: the masks read too dark).
  const property = actor.getProperty();
  property.setAmbient(SURFACE_LIGHT.ambient);
  property.setDiffuse(SURFACE_LIGHT.diffuse);
  property.setSpecular(SURFACE_LIGHT.specular);
  property.setSpecularPower(SURFACE_LIGHT.specularPower);
  return actor;
}

/**
 * Keeps the surfaces of the workspace's shown volume masks of series `seriesId` on rendering
 * `rendering` (null: none shown): rebuilt `REBUILD_MS` after a mask's last change.
 */
export function useRenderingSurfaces(
  rendering: Types.IVolumeViewport | null,
  seriesId: string,
  layer: LabelmapLayer | null,
  onSurfaces?: (surfaces: RenderingSurfaces | null) => void,
): void {
  const shown = useMemo(
    () =>
      (layer?.labelmaps ?? []).filter(
        (mask) => mask.seriesId === seriesId && mask.assetId === undefined && mask.labelmap,
      ),
    [layer?.labelmaps, seriesId],
  );
  const opacity = layer?.opacity ?? 0;
  const surfaces = useRef<RenderingSurfaces | null>(null);
  const report = useRef(onSurfaces);
  report.current = onSurfaces;

  useEffect(() => {
    if (!rendering) return;
    const current = new RenderingSurfaces(rendering);
    surfaces.current = current;
    report.current?.(current);
    return () => {
      current.dispose();
      surfaces.current = null;
      report.current?.(null);
    };
  }, [rendering]);

  useEffect(() => {
    surfaces.current?.update(shown, opacity);
  }, [rendering, shown, opacity]);

  // Strokes change a mask in place: build again once the reader pauses.
  useEffect(() => {
    if (!rendering) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => surfaces.current?.update(shown, opacity), REBUILD_MS);
    };
    const stops = shown.flatMap(({ labelmap }) => (labelmap ? [labelmap.subscribe(changed)] : []));
    return () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [rendering, shown, opacity]);
}
