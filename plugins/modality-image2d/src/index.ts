import type { DeidCatalog, ModalityPlugin } from "@yggdrasil/plugin-api";
import type { ModalityDescriptor } from "@yggdrasil/specs";
import deid from "../deid.json" with { type: "json" };
import descriptor from "../descriptor.json" with { type: "json" };

/** `ygg.image2d@1`: projection radiographs and clinical photos from DICOM, PNG and JPEG (spec §5). */
export const image2d: ModalityPlugin = {
  descriptor: descriptor as ModalityDescriptor,
  deid: deid as DeidCatalog,
};
