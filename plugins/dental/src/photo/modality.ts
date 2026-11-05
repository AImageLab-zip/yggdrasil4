/**
 * `it.unimore.aimagelab.dental.photo-set@1`: an orthodontic intraoral photo set, a study of five
 * views (frontal, left and right buccal, upper and lower occlusal), each a series of its own matched
 * to the entry's sequence for it. Every member of `ModalityPlugin` but `exporters` (Phase 2) is set.
 */
import type { DeidCatalog, HangingProtocol, ModalityPlugin } from "@yggdrasil/plugin-api";
import type { ModalityDescriptor } from "@yggdrasil/specs";
import { KEEP_ICC, PHOTO_SET_ID, PHOTO_SET_VERSION, PROFILE } from "./pipeline.ts";
import { photoSamples } from "./samples.ts";
import { formatOf } from "./strip.ts";
import { PhotoViewer } from "./Viewer.tsx";

export const descriptor: ModalityDescriptor = {
  id: PHOTO_SET_ID,
  version: PHOTO_SET_VERSION,
  name: "Intraoral photo set",
  description:
    "Orthodontic intraoral photos in five standard views (frontal, left and right buccal, upper and lower occlusal), from JPEG and PNG files named by their view.",
  icon: "smile",
  category: "clinical-photography",
  keywords: ["dental", "orthodontics", "intraoral", "photo", "occlusal", "buccal"],
  coordinateSpaces: ["pixel"],
  formats: [
    { id: "jpeg", name: "JPEG", mediaTypes: ["image/jpeg"], extensions: ["jpg", "jpeg"] },
    { id: "png", name: "PNG", mediaTypes: ["image/png"], extensions: ["png"] },
  ],
  deid: { profiles: [PROFILE], options: [KEEP_ICC] },
  layouts: ["single"],
  hangingProtocols: ["five-views"],
  supportsSequences: true,
  // Series-level answers the task panel shows beside the photo. The viewer draws no shapes: the
  // host's shape tools live in its own viewers, which a catalog viewer cannot reach.
  annotationTypes: [
    "ygg.classification.single@1",
    "ygg.classification.multi@1",
    "ygg.classification.boolean@1",
    "ygg.value.text@1",
  ],
};

export const deid: DeidCatalog = {
  profiles: [
    {
      id: PROFILE,
      name: "Strip photo metadata",
      description:
        "Removes EXIF (camera, serial number, dates, GPS), XMP, IPTC, comments, thumbnails and PNG text chunks, keeping only what decoders need. The pixels are not touched or encoded again; the EXIF orientation is kept as metadata so viewers turn the photo upright.",
    },
  ],
  options: [
    {
      id: KEEP_ICC,
      name: "Keep colour profile",
      description:
        "Keeps the embedded ICC colour profile (APP2 in JPEG, iCCP in PNG), which describes the camera's colours and nothing about the patient.",
      default: true,
    },
  ],
};

/**
 * The five views on a 2 × 3 grid, as a dentist lays out a photo set facing the patient: the right
 * buccal, frontal and left buccal views above, the occlusal views below; the sixth cell takes any
 * other series of the study.
 */
export const fiveViews: HangingProtocol = {
  rows: 2,
  columns: 3,
  cells: [
    { sequence: "right-buccal" },
    { sequence: "frontal" },
    { sequence: "left-buccal" },
    { sequence: "upper-occlusal" },
    { sequence: "lower-occlusal" },
    {},
  ],
};

export const photoSet = (ingest: () => Worker): ModalityPlugin => ({
  descriptor,
  deid,
  // First bytes only: the view is read from the name in `scan`, which says why a name is refused.
  accept: [
    { format: "jpeg", headBytes: 3, matches: (probe) => formatOf(probe.head) === "jpeg" },
    { format: "png", headBytes: 8, matches: (probe) => formatOf(probe.head) === "png" },
  ],
  ingest,
  viewers: { single: PhotoViewer },
  layoutsFor: () => ["single"],
  hangingProtocols: { "five-views": fiveViews },
  previewSamples: photoSamples,
});
