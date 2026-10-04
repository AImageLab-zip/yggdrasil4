/** The stub ingest worker (tests only; see `stub.ts`): the stub in front of a plugin's ingest. */
import { createIngest } from "@yggdrasil/ingest";
import { IMAGE2D_INGEST } from "@yggdrasil/modality-image2d/ingest";
import { VOLUME_INGEST } from "@yggdrasil/modality-volume/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { withStub } from "./stub.ts";

const config = self.name.endsWith("ygg.image2d") ? IMAGE2D_INGEST : VOLUME_INGEST;
serveIngest(withStub(createIngest(config)));
