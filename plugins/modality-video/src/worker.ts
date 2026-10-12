/** The plugin's ingest worker (spec §5): group and de-identify uploaded videos. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { VIDEO_INGEST } from "./ingest.ts";

serveIngest(createIngest(VIDEO_INGEST));
