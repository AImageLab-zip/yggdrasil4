/** The plugin's ingest worker (spec §5): read and de-identify uploaded slides. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { SLIDE_INGEST } from "./ingest.ts";

serveIngest(createIngest(SLIDE_INGEST));
