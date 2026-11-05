/**
 * The dental catalog plugin, `it.unimore.aimagelab.dental`: the worked example of every
 * extension point of the browser plugin API (the README maps each to its code).
 *
 * - `it.unimore.aimagelab.dental.odontogram@1`: an FDI tooth chart (`odontogram/`).
 * - `it.unimore.aimagelab.dental.tooth-marker@1`: a point labelled with a tooth (`marker/`).
 * - `it.unimore.aimagelab.dental.photo-set@1`: intraoral photos in five views (`photo/`).
 *
 * The module imports types and the authoring kit only: React, the design system and React Intl
 * are the app's, from the host. It is also the photo set's ingest worker: a catalog plugin is one
 * module, so the worker is this module started again, which then serves the pipeline instead of
 * registering anything. The worker has no host, and the pipeline needs none.
 */
import { definePlugin } from "@yggdrasil/plugin-api/author";
import { serveIngest } from "@yggdrasil/plugin-api/ingest";
import { markerType } from "./marker/type.tsx";
import { odontogramType } from "./odontogram/type.ts";
import { photoSet } from "./photo/modality.ts";
import { photoPipeline } from "./photo/pipeline.ts";

/** Inside a dedicated worker (no document), this module is the ingest worker. */
if (
  !("document" in globalThis) &&
  typeof (globalThis as { importScripts?: unknown }).importScripts === "function"
) {
  serveIngest(photoPipeline());
}

/** Starts this module again as the photo set's ingest worker (the host pools them). */
const ingest = () =>
  new Worker(import.meta.url, { type: "module", name: "dental photo-set ingest" });

export default definePlugin((h) => ({
  modalities: [photoSet(ingest)],
  annotationTypes: [odontogramType(h), markerType(h)],
}));
