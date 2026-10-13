/** The stub ingest worker (tests only; see `stub.ts`): the stub in front of a plugin's ingest. */
import { createIngest } from "@yggdrasil/ingest";
import { IMAGE2D_INGEST } from "@yggdrasil/modality-image2d/ingest";
import { MESH_INGEST } from "@yggdrasil/modality-mesh/ingest";
import { SIGNAL_INGEST } from "@yggdrasil/modality-signal/ingest";
import { SLIDE_INGEST } from "@yggdrasil/modality-slide/ingest";
import { ULTRASOUND_INGEST } from "@yggdrasil/modality-ultrasound/ingest";
import { VIDEO_INGEST } from "@yggdrasil/modality-video/ingest";
import { VOLUME_INGEST } from "@yggdrasil/modality-volume/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { withStub } from "./stub.ts";

const config = self.name.endsWith("ygg.image2d")
  ? IMAGE2D_INGEST
  : self.name.endsWith("ygg.video")
    ? VIDEO_INGEST
    : self.name.endsWith("ygg.slide")
      ? SLIDE_INGEST
      : self.name.endsWith("ygg.ultrasound")
        ? ULTRASOUND_INGEST
        : self.name.endsWith("ygg.mesh")
          ? MESH_INGEST
          : self.name.endsWith("ygg.signal")
            ? SIGNAL_INGEST
            : VOLUME_INGEST;
serveIngest(withStub(createIngest(config)));
