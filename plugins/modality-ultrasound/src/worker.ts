/** The plugin's ingest worker (spec §5): group and de-identify ultrasound images and cine loops. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { ULTRASOUND_INGEST } from "./ingest.ts";

serveIngest(createIngest(ULTRASOUND_INGEST));
