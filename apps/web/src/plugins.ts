/**
 * The plugins this app ships (spec §1 principle 3, `docs/architecture.md` §3): the MVP modality
 * plugins and annotation types, registered once. The wizard, the field renderer and later the
 * viewers resolve manifest refs (`id@major`) through it.
 */
import { classificationTypes } from "@yggdrasil/annotation-classification";
import { geometryTypes } from "@yggdrasil/annotation-geometry";
import { referenceTypes } from "@yggdrasil/annotation-references";
import { segmentationTypes } from "@yggdrasil/annotation-segmentation";
import { temporalTypes } from "@yggdrasil/annotation-temporal";
import { valueTypes } from "@yggdrasil/annotation-values";
import { forms } from "@yggdrasil/modality-forms";
import { image2d } from "@yggdrasil/modality-image2d";
import { mesh } from "@yggdrasil/modality-mesh";
import { signal } from "@yggdrasil/modality-signal";
import { slide } from "@yggdrasil/modality-slide";
import { ultrasound } from "@yggdrasil/modality-ultrasound";
import { video } from "@yggdrasil/modality-video";
import { volume } from "@yggdrasil/modality-volume";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import { withStubIngest } from "./upload/stub/stub.ts";

// The E2E suite uploads stub files through the ingest seam (WP-21) until real ingest (WP-22).
const stub = import.meta.env.VITE_YGG_STUB_INGEST === "1";

export const registry = new PluginRegistry();
for (const modality of [volume, image2d, video, slide, ultrasound, mesh, signal, forms]) {
  registry.registerModality(stub && modality !== forms ? withStubIngest(modality) : modality);
}
for (const type of [
  ...classificationTypes,
  ...valueTypes,
  ...geometryTypes,
  ...segmentationTypes,
  ...referenceTypes,
  ...temporalTypes,
]) {
  registry.registerAnnotationType(type);
}
