/**
 * The plugins this app ships (spec §1 principle 3, `docs/architecture.md` §3): the MVP modality
 * plugins and annotation types, registered once. The wizard, the field renderer and later the
 * viewers resolve manifest refs (`id@major`) through it.
 */
import { classificationTypes } from "@yggdrasil/annotation-classification";
import { geometryTypes } from "@yggdrasil/annotation-geometry";
import { segmentationTypes } from "@yggdrasil/annotation-segmentation";
import { valueTypes } from "@yggdrasil/annotation-values";
import { forms } from "@yggdrasil/modality-forms";
import { image2d } from "@yggdrasil/modality-image2d";
import { volume } from "@yggdrasil/modality-volume";
import { PluginRegistry } from "@yggdrasil/plugin-api";

export const registry = new PluginRegistry();
for (const modality of [volume, image2d, forms]) registry.registerModality(modality);
for (const type of [
  ...classificationTypes,
  ...valueTypes,
  ...geometryTypes,
  ...segmentationTypes,
]) {
  registry.registerAnnotationType(type);
}
