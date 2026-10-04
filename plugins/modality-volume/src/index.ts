import { StackViewer } from "@yggdrasil/cornerstone";
import { acceptRules } from "@yggdrasil/ingest/accept";
import type { DeidCatalog, ModalityPlugin } from "@yggdrasil/plugin-api";
import type { ModalityDescriptor } from "@yggdrasil/specs";
import deid from "../deid.json" with { type: "json" };
import descriptor from "../descriptor.json" with { type: "json" };
import { VOLUME_INGEST } from "./ingest.ts";

/** `ygg.volume@1`: CT, MRI, CBCT and PET/CT volumes from DICOM, NIfTI and NRRD (spec §5). */
export const volume: ModalityPlugin = {
  descriptor: descriptor as ModalityDescriptor,
  deid: deid as DeidCatalog,
  accept: acceptRules(VOLUME_INGEST),
  ingest: () =>
    new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
      name: "ygg.volume ingest",
    }),
  viewers: { stack: StackViewer },
};
