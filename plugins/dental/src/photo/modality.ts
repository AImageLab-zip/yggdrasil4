/**
 * `it.unimore.aimagelab.dental.photo-set@1`: an orthodontic intraoral photo set, a study of five
 * views (frontal, left and right buccal, upper and lower occlusal), each a series of its own matched
 * to the entry's sequence for it. Every member of `ModalityPlugin` but `exporters` (Phase 2) is set.
 */
import type {
  DeidCatalog,
  DescriptorMessageIds,
  HangingProtocol,
  ModalityPlugin,
} from "@yggdrasil/plugin-api";
import type { ModalityDescriptor } from "@yggdrasil/specs";
import { messages } from "../messages.ts";
import { KEEP_ICC, PHOTO_SET_ID, PHOTO_SET_VERSION, PROFILE } from "./pipeline.ts";
import { photoSamples } from "./samples.ts";
import { formatOf } from "./strip.ts";
import { PhotoViewer } from "./Viewer.tsx";

export const descriptor: ModalityDescriptor = {
  id: PHOTO_SET_ID,
  version: PHOTO_SET_VERSION,
  name: messages.photoSetName.defaultMessage,
  description: messages.photoSetDescription.defaultMessage,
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

/** The catalog IDs that translate the descriptor's texts (plugin API 1.10.0). */
export const messageIds: DescriptorMessageIds = {
  name: messages.photoSetName.id,
  description: messages.photoSetDescription.id,
};

export const deid: DeidCatalog = {
  profiles: [
    {
      id: PROFILE,
      name: messages.stripName.defaultMessage,
      description: messages.stripDescription.defaultMessage,
      nameId: messages.stripName.id,
      descriptionId: messages.stripDescription.id,
    },
  ],
  options: [
    {
      id: KEEP_ICC,
      name: messages.keepIccName.defaultMessage,
      description: messages.keepIccDescription.defaultMessage,
      nameId: messages.keepIccName.id,
      descriptionId: messages.keepIccDescription.id,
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
  messageIds,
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
